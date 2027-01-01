import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { formatAgentNameListFolded } from '@/components/capabilities/identity/agentNameList';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { WORK_STATUS_WORKING_SPINNER_VARIANT } from '@/components/work/status/workStatusTreatment';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { useWorkStops, type WorkStandstill } from './workStops';

type Note = Readonly<{ icon: IconName; attention?: true; title: string; body: string }>;

function describeStandstill({ silent, standsStill, stoppedCount, waiting, failures, helpers }: WorkStandstill): Note {
    const count = silent.length;
    if (count > 0) {
        const names = formatAgentNameListFolded(silent.map(agent => agent.name));
        const asking = silent.some(agent => agent.asking);
        return standsStill
            ? { icon: 'stop', title: t('stepIn.someSilent', { stopped: stoppedCount, names, count }),
                body: asking ? t('stepIn.asking') : t('stepIn.mayRun', { count }) }
            : { icon: 'warning-circle', attention: true,
                title: t('stepIn.silentSince', { names, count, time: formatAsOfTime(Math.min(...silent.map(agent => agent.sinceMs))) }),
                body: asking ? t('stepIn.asking') : t('stepIn.othersWentOn', { count }) };
    }
    const failure = failures.length > 0 ? failures.join(' ') : null;
    if (standsStill && helpers !== 'known') return { icon: 'stop', title: t('stepIn.line.stopped', { count: stoppedCount }),
        body: failure ?? t(helpers === 'unknown' ? 'stepIn.othersUnknown' : 'stepIn.madeIsKept') };
    return standsStill ? { icon: 'stop', title: t('stepIn.standsStill'),
        body: failure ?? t(waiting.length > 0 ? 'stepIn.standsStillBody' : 'stepIn.madeIsKept') }
        : { icon: 'check-circle', title: t('stepIn.stoppedToo', { names: formatAgentNameListFolded(waiting.map(agent => agent.name)), count: waiting.length }),
            body: failure ?? t('stepIn.madeIsKept') };
}

/** One line on the message field about work that stands still, with the one thing to do about it. */
export function WorkNote({ testID, icon, attention, title, body, children }: React.PropsWithChildren<Note & Readonly<{ testID: string }>>) {
    const { theme } = useUnistyles();
    return (
        <View testID={testID} accessibilityLiveRegion="polite" style={styles.note}>
            <View style={styles.what}>
                <View style={styles.icon}><Icon name={icon} size={18}
                    color={attention ? theme.colors.state.warning.foreground : theme.colors.text.primary} /></View>
                <View style={styles.words}>
                    <Text variant="body" emphasis="semiBold" style={styles.title}>{title}</Text>
                    <Text variant="body" style={styles.body}>{body}</Text>
                </View>
            </View>
            {children}
        </View>
    );
}

/**
 * On the message field after a Stop all, also with Work closed: who stands still, who never answered, and the one thing
 * to do about it. It goes once everyone works again.
 */
export function WorkStandstillNote() {
    const { theme } = useUnistyles();
    const { goOn, retry, retryable, standstill } = useWorkStops();
    if (!standstill) return null;
    const { silent, standsStill, waiting } = standstill;
    const asking = silent.some(agent => agent.asking);
    const retryKeys = new Set(retryable(silent.map(agent => agent.key)).map(target => target.key));
    return (
        <WorkNote testID="session-work-standstill" {...describeStandstill(standstill)}>
            {asking ? <ActivitySpinner size={14} color={theme.colors.text.secondary} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} />
                : retryKeys.size > 0 ? <RoundButton testID="session-work-standstill-again" size="small" display="secondary"
                    title={t('stepIn.tryAgain', { name: formatAgentNameListFolded(silent.filter(agent => retryKeys.has(agent.key)).map(agent => agent.name)) })}
                    onPress={() => retry([...retryKeys])} />
                    : silent.length === 0 && waiting.length > 0 ? <RoundButton testID="session-work-standstill-go-on" size="small" display="secondary"
                        title={standsStill ? t('stepIn.goOnAll') : t('stepIn.goOn', { name: formatAgentNameListFolded(waiting.map(agent => agent.name)) })}
                        onPress={() => fireAndForget(goOn(waiting.map(agent => agent.key)), { tag: 'WorkStandstillNote.goOn' })} /> : null}
        </WorkNote>
    );
}

const styles = StyleSheet.create(theme => ({
    // On a phone the button moves under the words, on their edge.
    note: {
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s8,
        paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s14,
        borderBottomWidth: 1, borderBottomColor: theme.colors.border.subtle,
    },
    what: { flexDirection: 'row', gap: theme.space.s10, flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 0 },
    icon: { paddingTop: 1 },
    words: { flex: 1, minWidth: 0 },
    title: { color: theme.colors.text.primary },
    body: { color: theme.colors.text.secondary },
}));

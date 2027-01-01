import * as React from 'react';
import { readSessionCrewRowTitleV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { HAPPIER_WORK_PANE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { readSessionCanStop } from '@/components/sessions/actions/sessionActionContext';
import { selectSessionViewShellSessionForRouteState } from '@/components/sessions/shell/sessionViewStableSession';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { isBackgroundOnlyWorkStatus } from '@/components/work/status/resolveWorkStatusTone';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { useStorage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { useDeviceType } from '@/utils/platform/responsive';

import type { SessionCrewTreeRow } from './projectSessionCrewTree';
import type { WorkItem, WorkStateGroups } from './workProjection';
import { useWorkStops } from './workStops';

/**
 * What goes on under the lead: the Sessions that work or wait for someone, with every Session between them and the
 * lead (a quiet one starts again when its own agents report), and the Subagents that run inside the lead.
 */
function readWorkUnderLead(groups: WorkStateGroups): Readonly<{ sessions: readonly WorkItem[]; runCount: number }> {
    const live = [...groups.needsYou, ...groups.working];
    const byKey = new Map([...live, ...groups.recent].map(item => [item.key, item]));
    const sessions = new Set<WorkItem>();
    const add = (item: WorkItem | undefined): void => {
        if (item?.kind !== 'session' || sessions.has(item)) return;
        if (item.parentKey !== null) add(byKey.get(item.parentKey));
        sessions.add(item);
    };
    live.forEach(add);
    return { sessions: [...sessions], runCount: live.filter(item => item.kind === 'background_run').length };
}

/** What the list calls a Session: its row's title, or its own when no row started it. */
function readNameInTree(branches: readonly SessionCrewTreeRow[], item: WorkItem): string | null {
    for (const { row, starts } of branches) {
        for (const start of starts) {
            const name = start.item.key === item.key ? readSessionCrewRowTitleV1(row) : readNameInTree(start.children, item);
            if (name) return name;
        }
    }
    return null;
}

/**
 * "Stop all 3 agents" beside the Crew's heading: the lead and everyone who works under it. Offered while it stops more
 * than one agent; only what this person may stop is counted. Once everything stands still, "Go on" stands in its place.
 * On the line above the message field, after the lead's own turn was stopped, one helper under it is enough.
 */
export function SessionCrewStopAll(props: Readonly<{
    sessionId: string;
    serverId: string;
    title: string;
    /** False in a member's own list, which starts at that member. */
    leadsCrew: boolean;
    inner: readonly SessionCrewTreeRow[];
    groups: WorkStateGroups;
    leadStatus: WorkItem['status'] | null | undefined;
    place?: 'heading' | 'line';
}>) {
    const onLine = props.place === 'line';
    const phone = useDeviceType() === 'phone';
    const { serverId, sessionId, groups } = props;
    const { goOn, helpers, standstill, stopAll, stoppingAll } = useWorkStops();
    const { sessions, runCount } = React.useMemo(() => readWorkUnderLead(groups), [groups]);
    const ids = React.useMemo(() => [sessionId, ...sessions.flatMap(item => item.open.kind === 'session' ? [item.open.sessionId] : [])],
        [sessionId, sessions]);
    const states = useStorage(state => ids.map(id => {
        const session = selectSessionViewShellSessionForRouteState(state, id, serverId);
        if (!session?.active) return 'off';
        return readSessionCanStop(session) ? 'stop' : 'keep';
    }).join(' '), { sessions: ids }).split(' ');
    // Its words stay while it stops, although the count falls with each Session that ends.
    const [asked, setAsked] = React.useState('');

    const targets = ids.filter((_, index) => states[index] === 'stop');
    const keeps = ids.filter((_, index) => states[index] === 'keep');
    const withLead = states[0] === 'stop';
    // In-session Runs end with their Session, which may have no independent work beside them.
    // On the line the lead's own turn was stopped already, so only those who still work are counted.
    const leadCount = Number(!onLine && withLead && !(runCount > 0 && isBackgroundOnlyWorkStatus(props.leadStatus)));
    const underCount = targets.length - Number(withLead) + (withLead ? runCount : 0);
    const count = underCount + leadCount;
    const label = stoppingAll ? asked : onLine && (phone || count < 2) ? t('stepIn.line.stopAll') : t(keeps.length > 0 ? 'crews.stopSome' : 'crews.stopAll', { count });

    const stop = useEventCallback(async () => {
        const names = new Map(ids.map((id, index) => {
            const item = sessions[index - 1];
            return [id, item ? readNameInTree(props.inner, item) ?? item.title : props.title];
        }));
        const under = { count: underCount };
        const message = [
            !withLead ? t('crews.stopAllOthers', { count })
                : props.leadsCrew ? t('crews.stopAllWithLead', under) : t('crews.stopAllWithMember', { name: props.title, ...under }),
            ...(keeps.length > 0 ? [t('crews.stopAllKeeps', { names: joinList(keeps.map(id => names.get(id)!)) })] : []),
            ...(helpers === 'unknown' ? [t('stepIn.othersUnknown')] : []),
        ].join('\n\n');
        if (!await Modal.confirm(label, message, { confirmText: t('localServices.actions.stopConfirmCta'), destructive: true })) return;
        setAsked(label);
        stopAll(sessions.flatMap(item => item.open.kind === 'session' && targets.includes(item.open.sessionId) ? [item.key] : []));
    });

    if (standstill?.standsStill) {
        const keys = standstill.waiting.map(({ key }) => key);
        return keys.length === 0 ? null : <TextLinkButton testID="session-crew-go-on"
            label={t(standstill.silent.length > 0 ? 'stepIn.goOnOthers' : 'stepIn.goOnAll')}
            onPress={() => fireAndForget(goOn(keys), { tag: 'SessionCrewStopAll.goOn' })} />;
    }
    if (!stoppingAll && count < 2 && !(onLine && withLead && underCount > 0)) return null;
    return <TextLinkButton testID="session-crew-stop-all" label={label} disabled={stoppingAll}
        onPress={() => fireAndForget(stop(), { tag: 'SessionCrewStopAll' })} />;
}

/** Under the heading while everything stands still: since when, that nothing made is lost, and why a Go on failed. */
export function SessionCrewStandstillLine() {
    const { theme } = useUnistyles();
    const { standstill } = useWorkStops();
    if (!standstill?.standsStill) return null;
    return <View testID="session-crew-standstill" accessible style={styles.line}>
        <View style={styles.icon}><Icon name="stop" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /></View>
        <Text variant="body" style={styles.words}>
            {[t('stepIn.stoppedByYou', { time: formatAsOfTime(standstill.stoppedAtMs) }), ...(standstill.helpers === 'unknown' ? [t('stepIn.othersUnknown')] : []), ...standstill.failures].join(' ')}
        </Text>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    line: {
        flexDirection: 'row', gap: theme.space.s8, paddingBottom: theme.space.s10,
        paddingHorizontal: HAPPIER_WORK_PANE_METRICS.rowInsetPx, borderBottomWidth: 1, borderBottomColor: theme.colors.border.subtle,
    },
    icon: { width: ICON_SIZE.sm, height: 20, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, color: theme.colors.text.primary },
}));

import * as React from 'react';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { useUnistyles } from 'react-native-unistyles';

import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { listVisibleSessionActionIds } from '@/components/sessions/actions/sessionActionAvailability';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { executeSessionAction } from '@/components/sessions/actions/sessionActionExecution';
import { SESSION_ACTION_MAKE_BOT_ID } from '@/components/sessions/actions/sessionActionIds';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { useWorkflowRunDetailRead } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useActiveServerAccountScopeLifetime, useSession } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { t } from '@/text';
import { describeRepeatSchedule } from './RepeatResultButton';
import { pickRepeatResultSchedule, showRepeatResultSheet, useRepeatResultSchedules, useRepeatSessionReader } from './RepeatResultSheet';
import { showResultMonthSheet } from './ResultMonthSheet';
import { readRepeatResultEventName, showRepeatResultEventSheet, useRepeatResultEventOptions } from './RepeatResultEventSheet';
import { readRepeatResultForm } from './repeatResult';
import { readRepeatResultEvent } from './repeatResultEvent';
import { useRepeatExactly } from './useRepeatExactly';
import { readRepeatResultRunId } from './useRepeatResultOrigin';
import { useRepeatResultRow } from './useRepeatResultRow';
import { useResultSetup } from './useResultSetup';

const MENU_MIN_WIDTH = 320;

/** The row it stands in decides: its size, and only the mark where a phone's line has no room for a third worded button. */
type ButtonLook = Readonly<{ size: 'small' | 'normal'; iconOnly: boolean }>;

/** What a finished result is good for besides itself: another month of it, one every month, one whenever something happens, its conversation as a Bot, its setup, or exactly the same once more. */
export function UseResultAgainButton(props: ButtonLook & Readonly<{ artifact: DecryptedArtifact; bodyVersion: number | undefined; serverId: string | null }>) {
    const { artifact, bodyVersion, serverId, size, iconOnly } = props;
    const found = useRepeatResultRow(artifact, bodyVersion, serverId);
    return found ? <UseAgain {...found} size={size} iconOnly={iconOnly} /> : null;
}

function UseAgain(props: ButtonLook & Readonly<{ row: ReturnedResultRow; sessionId: string }>) {
    const { row, sessionId } = props;
    const { theme } = useUnistyles();
    const phone = useViewportClass() === 'compact';
    const [open, setOpen] = React.useState(false);
    // The schedules are read when somebody opens the menu, not with every result that is looked at.
    const { schedules, sets } = useRepeatResultSchedules(open ? sessionId : null);
    const schedule = pickRepeatResultSchedule(schedules);
    // The editor that saves the setup stays beside the menu, and needs its conversation as long.
    const [setupOpened, setSetupOpened] = React.useState(false);
    const usedSessionId = open || setupOpened ? sessionId : '';
    const session = useSession(usedSessionId, row.serverId);
    const readSession = useRepeatSessionReader(row.serverId, usedSessionId);
    const runId = React.useMemo(() => usedSessionId ? readRepeatResultRunId(row, readSession()) : null, [readSession, row, usedSessionId]);
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const accountLifetime = activeLifetime && areServerProfileIdentifiersEquivalent(activeLifetime.scope.serverId, row.serverId) ? activeLifetime : null;
    const event = React.useMemo(() => {
        const saved = readRepeatResultEvent(sets, sessionId);
        return saved?.on ? saved : null;
    }, [sessionId, sets]);
    // One that is on is called as its plugin calls it; nothing is read for a menu that has none.
    const { events, machineId } = useRepeatResultEventOptions(row.serverId, usedSessionId, accountLifetime, open && event !== null);
    const eventName = event ? readRepeatResultEventName(event, events, { machineId, serverId: row.serverId }) : null;
    const canFollow = accountLifetime !== null;
    const { detail } = useWorkflowRunDetailRead(runId, accountLifetime, open);
    const setup = useResultSetup({ row, sessionId, session, detail, accountLifetime, iconColor: theme.colors.text.secondary });
    const repeat = useRepeatExactly(detail, accountLifetime);
    const navigateToSession = useNavigateToSession();
    const chatName = useConversationName(row.serverId, usedSessionId);
    const botName = session && readSessionBotV1(session.metadata?.bot)?.kind === 'bot' ? chatName : null;
    // The conversation's own menu decides who may keep it as a Bot, and its action does it.
    const botTarget = React.useMemo(() => {
        const target = session && createSessionActionTarget({ session, serverId: row.serverId });
        return target && listVisibleSessionActionIds({ target, surface: 'sessionHeader' }).includes(SESSION_ACTION_MAKE_BOT_ID) ? target : null;
    }, [row.serverId, session]);
    const repeatFiles = repeat?.withFiles;
    const items = React.useMemo((): DropdownMenuItem[] => {
        const on = describeRepeatSchedule(schedule);
        const icon = (name: IconName) => <Icon name={name} size={18} color={theme.colors.text.secondary} />;
        const canMakeMonth = schedule === null || readRepeatResultForm(schedule)?.then.kind === 'sendPrompt';
        return [
            ...(canMakeMonth ? [{ id: 'month', category: t('repeatResult.again'), testID: 'use-again.month', icon: icon('arrows-clockwise'), title: t('repeatResult.anotherMonth'), subtitle: t('repeatResult.anotherMonthBody') }] : []),
            { id: 'every', category: t('repeatResult.again'), testID: 'use-again.every', icon: icon('calendar'), title: on ? t(`repeatResult.every.${on.word}`) : t('repeatResult.everyMore.month'),
                subtitle: on ? t('repeatResult.on', { next: on.next ? t('repeatResult.nextLine', { date: on.next.fullDate, month: null }) : '' }).trim() : t('repeatResult.comesByItself') },
            ...(canFollow ? [{ id: 'event', category: t('repeatResult.again'), testID: 'use-again.event', icon: icon('lightning'), title: t('repeatResult.event.menu'),
                subtitle: eventName ? t('repeatResult.event.onLine', { event: eventName }) : t('repeatResult.event.menuBody') }] : []),
            ...(botTarget ? [{ id: 'bot', category: t('repeatResult.again'), testID: 'use-again.bot', icon: icon(BOTS_GLYPH), title: t('repeatResult.keepAsBot'), subtitle: t('repeatResult.keepAsBotBody') }]
                : botName ? [{ id: 'bot-chat', category: t('repeatResult.again'), testID: 'use-again.bot-chat', icon: icon(BOTS_GLYPH), title: botName, subtitle: t('repeatResult.botChatBody') }] : []),
            // A group of its own without a heading: a line stands above it.
            ...(setup.offered ? [{ id: 'setup', category: '', testID: 'use-again.setup', icon: icon('book-bookmark'), title: t('repeatResult.saveSetup'), subtitle: t('repeatResult.saveSetupBody') }] : []),
            ...(repeatFiles !== undefined ? [{ id: 'exact', category: '', testID: 'use-again.exact', icon: icon('copy'), title: t('repeatResult.repeatExactly'),
                subtitle: t(repeatFiles ? 'repeatResult.sameStepsAndFiles' : 'repeatResult.sameSteps') }] : []),
        ];
    }, [botName, botTarget, canFollow, eventName, repeatFiles, schedule, setup.offered, theme]);
    // It opens over the result's own page, which may be white in a dark App: glass would swallow its words.
    return <><DropdownMenu testID="use-again-menu" solidOverlay open={open} onOpenChange={setOpen} items={items} matchTriggerWidth={false} minWidth={MENU_MIN_WIDTH} showCategoryTitles={phone} separateCategories
        popoverAccessibilityLabel={t('repeatResult.again')}
        onSelect={(id, selection) => {
            setOpen(false);
            if (id === 'month') showResultMonthSheet({ row, sessionId, schedule });
            else if (id === 'event') {
                if (accountLifetime) showRepeatResultEventSheet({ row, sessionId, lifetime: accountLifetime });
            } else if (id === 'bot') {
                if (botTarget) fireAndForget(executeSessionAction({ actionId: SESSION_ACTION_MAKE_BOT_ID, target: botTarget }), { tag: 'UseResultAgainButton.keepAsBot' });
            } else if (id === 'bot-chat') void navigateToSession(sessionId, { serverId: row.serverId });
            else if (id === 'setup') {
                setSetupOpened(true);
                setup.open(selection?.anchor);
            } else if (id === 'exact') repeat?.open();
            else showRepeatResultSheet(row);
        }}
        trigger={({ toggle }) => props.iconOnly
            ? <IconButton testID="artifact:use-again" variant="plain" iconName="arrows-clockwise" accessibilityLabel={t('repeatResult.again')} onPress={toggle} />
            : <RoundButton testID="artifact:use-again" size={props.size} display="secondary" title={t('repeatResult.again')}
                leading={<Icon name="arrows-clockwise" size={14} color={theme.colors.text.primary} />} onPress={toggle} />} />{setup.panel}</>;
}

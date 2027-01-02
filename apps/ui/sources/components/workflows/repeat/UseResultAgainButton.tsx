import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { listVisibleSessionActionIds } from '@/components/sessions/actions/sessionActionAvailability';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { executeSessionAction } from '@/components/sessions/actions/sessionActionExecution';
import { SESSION_ACTION_MAKE_BOT_ID } from '@/components/sessions/actions/sessionActionIds';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useSession } from '@/sync/store/hooks';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { t } from '@/text';
import { describeRepeatSchedule } from './RepeatResultButton';
import { pickRepeatResultSchedule, showRepeatResultSheet, useRepeatResultSchedules } from './RepeatResultSheet';
import { showResultMonthSheet } from './ResultMonthSheet';
import { readRepeatResultForm } from './repeatResult';
import { useRepeatResultRow } from './useRepeatResultRow';

const MENU_MIN_WIDTH = 320;

/** The row it stands in decides: its size, and only the mark where a phone's line has no room for a third worded button. */
type ButtonLook = Readonly<{ size: 'small' | 'normal'; iconOnly: boolean }>;

/** What a finished result is good for besides itself: another month of it, one every month, or its conversation as a Bot. */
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
    const { schedules } = useRepeatResultSchedules(open ? sessionId : null);
    const schedule = pickRepeatResultSchedule(schedules);
    const session = useSession(open ? sessionId : '', row.serverId);
    // The conversation's own menu decides who may keep it as a Bot, and its action does it.
    const botTarget = React.useMemo(() => {
        const target = session && createSessionActionTarget({ session, serverId: row.serverId });
        return target && listVisibleSessionActionIds({ target, surface: 'sessionHeader' }).includes(SESSION_ACTION_MAKE_BOT_ID) ? target : null;
    }, [row.serverId, session]);
    const items = React.useMemo((): DropdownMenuItem[] => {
        const on = describeRepeatSchedule(schedule);
        const icon = (name: IconName) => <Icon name={name} size={18} color={theme.colors.text.secondary} />;
        const canMakeMonth = schedule === null || readRepeatResultForm(schedule)?.then.kind === 'sendPrompt';
        return [
            ...(canMakeMonth ? [{ id: 'month', category: t('repeatResult.again'), testID: 'use-again.month', icon: icon('arrows-clockwise'), title: t('repeatResult.anotherMonth'), subtitle: t('repeatResult.anotherMonthBody') }] : []),
            { id: 'every', category: t('repeatResult.again'), testID: 'use-again.every', icon: icon('calendar'), title: on ? t(`repeatResult.every.${on.word}`) : t('repeatResult.everyMore.month'),
                subtitle: on ? t('repeatResult.on', { next: on.next ? t('repeatResult.nextLine', { date: on.next.fullDate, month: null }) : '' }).trim() : t('repeatResult.comesByItself') },
            ...(botTarget ? [{ id: 'bot', category: t('repeatResult.again'), testID: 'use-again.bot', icon: icon(BOTS_GLYPH), title: t('repeatResult.keepAsBot'), subtitle: t('repeatResult.keepAsBotBody') }] : []),
        ];
    }, [botTarget, schedule, theme]);
    // It opens over the result's own page, which may be white in a dark App: glass would swallow its words.
    return <DropdownMenu testID="use-again-menu" solidOverlay open={open} onOpenChange={setOpen} items={items} matchTriggerWidth={false} minWidth={MENU_MIN_WIDTH} showCategoryTitles={phone}
        popoverAccessibilityLabel={t('repeatResult.again')}
        onSelect={(id) => {
            setOpen(false);
            if (id === 'month') showResultMonthSheet({ row, sessionId, schedule });
            else if (id === 'bot') {
                if (botTarget) fireAndForget(executeSessionAction({ actionId: SESSION_ACTION_MAKE_BOT_ID, target: botTarget }), { tag: 'UseResultAgainButton.keepAsBot' });
            } else showRepeatResultSheet(row);
        }}
        trigger={({ toggle }) => props.iconOnly
            ? <IconButton testID="artifact:use-again" variant="plain" iconName="arrows-clockwise" accessibilityLabel={t('repeatResult.again')} onPress={toggle} />
            : <RoundButton testID="artifact:use-again" size={props.size} display="secondary" title={t('repeatResult.again')}
                leading={<Icon name="arrows-clockwise" size={14} color={theme.colors.text.primary} />} onPress={toggle} />} />;
}

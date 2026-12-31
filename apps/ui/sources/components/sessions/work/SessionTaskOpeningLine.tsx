import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { TranscriptWorkLine, TranscriptWorkName } from '@/components/sessions/transcript/events/SessionWorkEventRow';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import { NO_SESSION_TASK_LINKS, PresentedSessionTaskItemsContext } from './sessionWorkTaskItems';

const TITLE = '\ue000';

/**
 * Where a Session's work for a Task begins: which Task it is (lab agents-at-work, story 11). Only a reader who can open the
 * Task has it in their items. A Session that works for several Tasks names none here; its header lists them all.
 */
export const SessionTaskOpeningLine = React.memo(function SessionTaskOpeningLine({ sessionId }: Readonly<{ sessionId: string }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const shared = React.useContext(PresentedSessionTaskItemsContext);
    const [task, another] = (shared?.sessionId === sessionId ? shared.links : NO_SESSION_TASK_LINKS).filter(link => link.works);
    if (!task || another) return null;
    const [before, after] = t('sessionWork.cameBack.person.forTheTask', { title: TITLE }).split(TITLE);
    return <TranscriptWorkLine testID="transcript-session-task" glyph={<Icon name="check-square" size={16} color={theme.colors.text.secondary} />}>
        {before}<TranscriptWorkName testID="transcript-session-task-open" onPress={() => router.push(task.href as never)}>{task.title}</TranscriptWorkName>{after}
    </TranscriptWorkLine>;
});

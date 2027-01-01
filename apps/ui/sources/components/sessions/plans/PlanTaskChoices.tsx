import * as React from 'react';
import { HappierTaskChoiceList, HappierTaskChoiceRow, readPieceAgentFacts, resolvePieceGroup } from '@happier-dev/plugin-ui/presentation';
import { formatTriageTimestampV1, presentTriageStatusWordV1, TRIAGE_TASK_STATE_WORDS_V1 } from '@happier-dev/triage-protocol/v1';
import { useUnistyles } from 'react-native-unistyles';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { isWorkStatusNeedsYou, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useSessionSelector } from '@/sync/store/hooks';
import { getPreferredLanguage, t, tLoose } from '@/text';
import { getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';
import type { PlanTaskChoice } from './planTaskSaveState';

type ChoiceFacts = NonNullable<PlanTaskChoice['facts']>;
const whenOf = (atMs: number, format: 'relative' | 'absolute') => formatTriageTimestampV1(getPreferredLanguage(), atMs, format, Date.now());

/** Tasks about one issue share its title: the state, who worked on it and when tell them apart, in the words of the Task lists. */
export function PlanTaskChoices({ choices, serverId, onChoose, testID }: Readonly<{
    choices: readonly PlanTaskChoice[];
    serverId: string | null | undefined;
    onChoose: (task: PlanTaskChoice['task']) => void;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const listTheme = usePluginUiTheme(theme);
    // Two that would read the same show exactly when each was created.
    const reads = choices.map(({ facts }) => facts && `${facts.state} ${whenOf(facts.updatedAt, 'relative')}`);
    return (
        // The transcript has no presentation scope of its own: without one the shared rows fall back to the system's font.
        <CorePluginUiPresentationScope inherit>
            <HappierTaskChoiceList theme={listTheme} accessibilityLabel={t('plugins.triage.surface.detail.linkedTasks.many')}>
                {choices.map((choice, index) => <ChoiceRow key={`${choice.task.ownerAccountId}:${choice.task.taskId}`} choice={choice} serverId={serverId}
                    exact={reads.indexOf(reads[index]) !== reads.lastIndexOf(reads[index])} theme={listTheme}
                    onPress={() => onChoose(choice.task)} testID={`${testID}:${choice.task.taskId}`} />)}
            </HappierTaskChoiceList>
        </CorePluginUiPresentationScope>
    );
}

function ChoiceRow({ choice: { title, facts }, serverId, exact, ...row }: Readonly<{
    choice: PlanTaskChoice; serverId: string | null | undefined; exact: boolean;
}> & Pick<React.ComponentProps<typeof HappierTaskChoiceRow>, 'theme' | 'onPress' | 'showDivider' | 'testID'>) {
    const agent = useSessionSelector(facts?.sessionId ?? '', serverId, session => session ? getSessionWorkContextParts(session, serverId).agentLabel : null);
    const ready = useSessionSelector(facts?.sessionId ?? '', serverId, session => facts !== undefined && session !== null && isReadyForReview(facts, session));
    return <HappierTaskChoiceRow {...row} title={title} detail={facts && [
        presentTriageStatusWordV1(TRIAGE_TASK_STATE_WORDS_V1[ready ? 'ready_for_review' : facts.state], tLoose), agent,
        exact ? whenOf(facts.createdAt, 'absolute') : whenOf(facts.updatedAt, 'relative'),
    ].filter(Boolean).join(' · ')} />;
}

/** Work its agent has finished is ready for review, as the Task lists say it. */
function isReadyForReview({ state, readiness, atWork }: ChoiceFacts, session: Session): boolean {
    if (state !== 'started' || !atWork) return false;
    const facts = readSessionWorkStatusFacts(session, Date.now());
    const status = resolveWorkStatusTone({ kind: 'session', facts });
    return resolvePieceGroup({ state, readiness, questionWaiting: isWorkStatusNeedsYou(status),
        ...readPieceAgentFacts({ ...status, settled: facts.settled }) }) === 'ready_for_review';
}

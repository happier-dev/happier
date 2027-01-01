import * as React from 'react';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { HappierTaskChoiceList, HappierTaskChoiceRow } from '@happier-dev/plugin-ui/presentation';
import { formatTriageTimestampV1, presentTriageStatusWordV1, TRIAGE_TASK_STATE_WORDS_V1 } from '@happier-dev/triage-protocol/v1';
import { useUnistyles } from 'react-native-unistyles';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useClaimedTaskGroups } from '@/components/work/status/useClaimedTaskGroups';
import { describePieceGroup } from '@/components/work/status/workStatusBuckets';
import { useSessionSelector } from '@/sync/store/hooks';
import { getPreferredLanguage, t, tLoose } from '@/text';
import { getSessionWorkContextParts } from '@/utils/sessions/sessionUtils';
import type { PlanTaskChoice } from './planTaskSaveState';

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
    const claims = React.useMemo(() => choices.flatMap(({ task, facts }) => facts?.claim
        ? [{ ...facts.claim, id: buildTaskAddressKeyV1(task) }] : []), [choices]);
    const groups = useClaimedTaskGroups(serverId, claims);
    const words = choices.map(choice => {
        const group = groups.get(buildTaskAddressKeyV1(choice.task));
        return group && group !== 'working' ? describePieceGroup(group)
            : choice.facts && presentTriageStatusWordV1(TRIAGE_TASK_STATE_WORDS_V1[choice.facts.state], tLoose);
    });
    const reads = choices.map((choice, index) => choice.facts && `${words[index]} ${whenOf(choice.facts.updatedAt, 'relative')}`);
    return (
        // The transcript has no presentation scope of its own: without one the shared rows fall back to the system's font.
        <CorePluginUiPresentationScope inherit>
            <HappierTaskChoiceList theme={listTheme} accessibilityLabel={t('plugins.triage.surface.detail.linkedTasks.many')}>
                {choices.map((choice, index) => <ChoiceRow key={`${choice.task.ownerAccountId}:${choice.task.taskId}`} choice={choice} serverId={serverId}
                    status={words[index]} exact={reads.indexOf(reads[index]) !== reads.lastIndexOf(reads[index])} theme={listTheme}
                    onPress={() => onChoose(choice.task)} testID={`${testID}:${choice.task.taskId}`} />)}
            </HappierTaskChoiceList>
        </CorePluginUiPresentationScope>
    );
}

function ChoiceRow({ choice: { title, facts }, serverId, exact, status, ...row }: Readonly<{
    choice: PlanTaskChoice; serverId: string | null | undefined; exact: boolean; status?: string;
}> & Pick<React.ComponentProps<typeof HappierTaskChoiceRow>, 'theme' | 'onPress' | 'showDivider' | 'testID'>) {
    const agent = useSessionSelector(facts?.sessionId ?? '', serverId, session => session ? getSessionWorkContextParts(session, serverId).agentLabel : null);
    return <HappierTaskChoiceRow {...row} title={title} detail={facts && [
        status, agent,
        exact ? whenOf(facts.createdAt, 'absolute') : whenOf(facts.updatedAt, 'relative'),
    ].filter(Boolean).join(' · ')} />;
}

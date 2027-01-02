import * as React from 'react';
import type { ActionSettingsActionId } from '@happier-dev/protocol/actions/actionSettings';

import { RecordFacts } from '@/components/ui/lists/RecordFacts';
import { useSettingsSelector } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { selectVoiceCanApproveRequests } from '@/voice/context/voiceContextPrefs';

import { buildActionSettingsEntry, type ActionSettingsContributedAction } from '../buildActionSettingsEntries';
import { resolveAccountAnswer } from '../resolveActionSettingsEntryStatusSummary';
import { useActionSettingsAvailability } from '../useActionSettingsAvailability';

/** The Account's own answer for one Action, for each way it can be called, read from the same owner Settings → Actions edits. */
export const ActionPickerAccountAnswers = React.memo(function ActionPickerAccountAnswers(props: Readonly<{
    actionId: string;
    contributedActions: readonly ActionSettingsContributedAction[];
}>) {
    const settings = useSettingsSelector(state => state.actionsSettingsV1, ['actionsSettingsV1']);
    const scmRemoteConfirmPolicy = useSettingsSelector(state => state.scmRemoteConfirmPolicy, ['scmRemoteConfirmPolicy']);
    const voiceCanApproveRequests = useSettingsSelector(selectVoiceCanApproveRequests, ['voice']);
    const availability = useActionSettingsAvailability();
    const facts = React.useMemo(() => {
        const actionId = props.actionId as ActionSettingsActionId;
        const entry = buildActionSettingsEntry({ actionId, settings, availability, contributedActions: props.contributedActions, translate: t });
        return entry?.targets.filter((target) => target.definition.kind === 'surface' && target.state !== 'unavailable').map((target) => {
            const { answer, control, conditional } = resolveAccountAnswer({
                settings, actionId, targetId: target.id, target: target.definition, selected: target.selected, scmRemoteConfirmPolicy, voiceCanApproveRequests,
            });
            const spoken = control.kind === 'approval' && control.value === 'default' ? control.spokenDefault : undefined;
            return { key: target.id, label: t(target.titleKey),
                value: t(spoken === 'reads_back' ? 'settingsActions.modes.readBack' : spoken ? 'settingsActions.modes.allowed' : conditional ? 'common.default' : answer === 'off' ? 'settingsActions.modes.off' : answer === 'ask_first' ? 'settingsActions.modes.askFirst' : 'settingsActions.modes.allowed') };
        }) ?? [];
    }, [availability, props.actionId, props.contributedActions, settings, scmRemoteConfirmPolicy, voiceCanApproveRequests]);
    return facts.length > 0 ? <RecordFacts testID="action-picker.details.account" facts={facts} /> : null;
});

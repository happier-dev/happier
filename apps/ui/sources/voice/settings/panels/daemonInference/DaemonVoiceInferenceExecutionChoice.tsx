import * as React from 'react';

import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { t } from '@/text';
import { VoiceExecutionMachineInlineField } from '@/voice/settings/panels/VoiceExecutionMachineSection';
import { useVoiceSttSettingRefs } from '@/voice/settings/useVoiceSttSettingRefs';
import type { LocalNeuralExecution } from '@happier-dev/protocol/daemon/voiceInference';

function normalizeExecution(execution: LocalNeuralExecution | null | undefined, allowDeviceSelection: boolean): LocalNeuralExecution {
    const normalizedExecution = execution ?? 'auto';
    if (!allowDeviceSelection && normalizedExecution === 'device') {
        return 'daemon';
    }
    return normalizedExecution;
}

/**
 * Where local neural voice runs: two or three short places, so a segmented choice with every option
 * visible. "On a machine" opens the one Voice execution machine's "Runs on" select right below it; Auto and
 * This device hide it (lab v12). A search for "Runs on" reveals it too, so the page always has its anchor.
 */
export function DaemonVoiceInferenceExecutionChoice(props: Readonly<{
    execution: LocalNeuralExecution | null | undefined;
    setExecution: (execution: LocalNeuralExecution) => void;
    allowDeviceSelection?: boolean;
}>): React.ReactElement {
    const allowDeviceSelection = props.allowDeviceSelection ?? true;
    const execution = normalizeExecution(props.execution, allowDeviceSelection);
    const machineSetting = useVoiceSttSettingRefs().executionMachine;
    const machineRevealRequested = useSettingRevealRequested([machineSetting]);
    const options = [
        { id: 'auto' as const, label: t('settingsVoice.local.daemonInference.execution.options.auto') },
        ...(allowDeviceSelection ? [{ id: 'device' as const, label: t('settingsVoice.local.daemonInference.execution.options.device') }] : []),
        { id: 'daemon' as const, label: t('settingsVoice.local.daemonInference.execution.options.daemon') },
    ];

    return (
        <>
            <SegmentedChoiceItem<LocalNeuralExecution>
                title={t('settingsVoice.local.daemonInference.execution.title')}
                testIDPrefix="settings.voice.localNeural.execution"
                options={options}
                value={execution}
                onChange={(next) => props.setExecution(!allowDeviceSelection && next === 'device' ? 'daemon' : next)}
            />
            {execution === 'daemon' || machineRevealRequested
                ? <VoiceExecutionMachineInlineField setting={machineSetting} />
                : null}
        </>
    );
}

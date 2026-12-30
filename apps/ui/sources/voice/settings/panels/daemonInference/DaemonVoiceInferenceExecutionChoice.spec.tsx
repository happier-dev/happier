import React from 'react';

import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { t } from '@/text';

afterEach(standardCleanup);

describe('DaemonVoiceInferenceExecutionChoice', () => {
    it('shows a saved device choice until the person picks a supported place', async () => {
        const setExecution = vi.fn();
        const { DaemonVoiceInferenceExecutionChoice } = await import('./DaemonVoiceInferenceExecutionChoice');

        const { tree } = await renderScreen(
            React.createElement(DaemonVoiceInferenceExecutionChoice, {
                execution: 'device',
                allowDeviceSelection: false,
                setExecution,
            }),
        );

        const segmented = tree.root.findByType(SegmentedChoiceItem);
        expect(segmented.props.value).toBe('device');
        expect(segmented.props.options).toContainEqual(expect.objectContaining({ id: 'device', disabled: true }));
        expect(tree.root.findAllByProps({ testID: 'settings.voice.executionMachine.field' })).toHaveLength(0);
        expect(setExecution).not.toHaveBeenCalled();

        await act(async () => { segmented.props.onChange('daemon'); });
        expect(setExecution).toHaveBeenCalledWith('daemon');
    });

    it('names the places, and opens Runs on right below only for On a machine', async () => {
        const { DaemonVoiceInferenceExecutionChoice } = await import('./DaemonVoiceInferenceExecutionChoice');
        const render = (execution: 'auto' | 'device' | 'daemon') => renderScreen(
            React.createElement(DaemonVoiceInferenceExecutionChoice, { execution, setExecution: () => {} }),
        );

        for (const execution of ['auto', 'device'] as const) {
            const screen = await render(execution);
            expect(screen.findByTestId('settings.voice.executionMachine.field')).toBeNull();
            await screen.unmount();
        }

        const onMachine = await render('daemon');
        const segmented = onMachine.tree.root.findByType(SegmentedChoiceItem);
        // The machine is never a segment: the option says where, and the select beneath says which machine.
        expect(segmented.props.options.map((option: { label: string }) => option.label)).toEqual([
            t('settingsVoice.local.daemonInference.execution.options.auto'),
            t('settingsVoice.local.daemonInference.execution.options.device'),
            t('settingsVoice.local.daemonInference.execution.options.daemon'),
        ]);
        expect(onMachine.findByTestId('settings.voice.executionMachine.field')).toBeTruthy();
        await onMachine.unmount();
    });
});

import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { CustomModal } from '@/modal/components/CustomModal';

import { WorkflowExperimentStart } from './WorkflowExperimentStart';

type Props = React.ComponentProps<typeof WorkflowExperimentStart>;

async function open(input: Partial<Props>) {
    const props = { inputs: [], values: {}, rawTextValues: {}, onChangeValues: vi.fn(), onChangeRawTextValues: vi.fn(), serverId: 'home', onRun: vi.fn(), ...input };
    return renderScreen(<CustomModal visible onClose={vi.fn()} config={{ id: 'experiment', type: 'custom', component: WorkflowExperimentStart as never, props,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'md' } } }} />);
}

describe('starting an experiment from a place that measured something', () => {
    it('starts the Run with what the place knew and what the person added', async () => {
        const onRun = vi.fn();
        const screen = await open({ onRun, values: { objective: 'Product page: load', now: { value: 3.4, unit: 'seconds' } } });
        expect(screen.getTextContent()).toContain('3.4 seconds now');
        await act(async () => { screen.findByTestId('experiment-start-enough')!.props.onChangeText('2'); });
        await act(async () => { screen.findByTestId('experiment-start-measured:script')!.props.onPress(); });
        await act(async () => { screen.findByTestId('experiment-start-script')!.props.onChangeText('./scripts/measure.sh'); });
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        expect(onRun).toHaveBeenCalledTimes(1);
        expect(onRun.mock.calls[0]![0]).toMatchObject({ objective: 'Product page: load', measurement: './scripts/measure.sh', now: { value: 3.4, unit: 'seconds' },
            goodEnough: { kind: 'measure', comparator: 'lt', target: '2', unit: 'seconds' }, mode: 'keep_trying', maxTries: 12 });
    });

    it('sends the agents that were chosen for its roles', async () => {
        const onRun = vi.fn();
        const roleOverrides = [{ roleId: 'builder', engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }];
        const definition = createWorkflowDefinitionFixture({ defaults: { roleId: 'builder' } });
        const screen = await open({ onRun, definition, retainedRequest: { input: { roleOverrides, inputs: {
            objective: 'Product page: load', measurement: './scripts/measure.sh', goodEnough: { kind: 'measure', id: 'goal', name: 'Load', measure: 'Load', subject: 'Product page',
                unit: 'seconds', comparator: 'lt', target: '2', precision: 1, mustStay: false, proof: 'self' },
        } } } as unknown as Props['retainedRequest'] });
        await act(async () => { screen.findByTestId('experiment-start')!.props.onPress(); });
        expect(onRun.mock.calls[0]?.[1]).toEqual(roleOverrides);
    });

    it('says why the last start was refused and keeps what was typed', async () => {
        const screen = await open({ values: { objective: 'Product page: load' }, startProblem: { message: 'This computer is offline.' } as Props['startProblem'] });
        expect(screen.findByTestId('experiment-start-problem')).toBeTruthy();
        expect(screen.findByTestId('experiment-start-objective')!.props.value).toBe('Product page: load');
    });
});

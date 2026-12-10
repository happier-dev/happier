import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { droidCloudUi } from './droidCloudUi';

it('replaces the saved environment with an exact Factory computer and keeps the retained Session ID copyable', async () => {
    const changed = vi.fn();
    const Environment = droidCloudUi.Environment;
    const field = 'new-session-factory-cloud-workspace-id';
    function ChooseWorkspace() {
        const [value, setValue] = React.useState('environment:env-before');
        return <Environment value={value} onChange={(next) => {
            setValue(next);
            changed(next);
        }} machineId="controller" scope={null} targetKey="factory" controller="ready"
        awaitingWake={false} awaitingPreparation={false} openAgentSetup={() => {}} />;
    }
    const screen = await renderScreen(<ChooseWorkspace />);
    try {
        expect(screen.findByTestId(field)?.props.value).toBe('env-before');
        await act(async () => screen.pressByTestId('new-session-factory-cloud-target:computer'));
        expect(changed).toHaveBeenLastCalledWith('');
        await act(async () => screen.changeTextByTestId(field, 'comp-42'));
        expect(changed).toHaveBeenLastCalledWith('computer:comp-42');
        expect(droidCloudUi.readHeader({ v: 1, agentId: 'droid', agent: { source: 'cloud', savedEnvironmentId: 'computer:comp-42' } }, 'factory-retained')).toMatchObject({
            navigation: { url: 'https://app.factory.ai' },
            copy: [{ id: 'id', value: 'factory-retained' }],
        });
    } finally {
        await screen.unmount();
    }
});

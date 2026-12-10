import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { devinCloudUi } from './devinCloudUi';

it('keeps Cloud placement incomplete until both Devin fields are valid and links the retained Session', async () => {
    const change = vi.fn();
    const Environment = devinCloudUi.Environment;
    const screen = await renderScreen(<Environment value="" onChange={change} machineId="controller" scope={null}
        targetKey="devin" controller="ready" awaitingWake={false} awaitingPreparation={false} openAgentSetup={() => {}} />);
    try {
        await act(async () => screen.changeTextByTestId('new-session-devin-cloud-organization', 'org-a'));
        expect(change).toHaveBeenLastCalledWith('');
        await act(async () => screen.changeTextByTestId('new-session-devin-cloud-repository', 'owner/repo'));
        expect(change).toHaveBeenLastCalledWith('org-a/owner/repo');

        const descriptor = { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org-a', repo: 'owner/repo' } } as const;
        expect(devinCloudUi.readHeader(descriptor, 'devin-retained')?.navigation?.url).toBe('https://app.devin.ai/sessions/devin-retained');
        expect(devinCloudUi.readHeader(descriptor, null)).toBeNull();
    } finally {
        await screen.unmount();
    }
});

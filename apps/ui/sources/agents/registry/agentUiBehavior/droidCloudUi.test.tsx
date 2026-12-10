import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { AgentCloudEnvironmentFields } from '@/components/sessions/new/placement/AgentCloudEnvironmentFields';
import { readAgentCloudHeader } from '../agentCloudDeclarationPresentation';
import { resolveAgentUiBehavior } from '../registryUiBehavior';

it('replaces the saved environment with an exact Factory computer and keeps the retained Session ID copyable', async () => {
    const changed = vi.fn();
    const cloud = resolveAgentUiBehavior('droid').cloud;
    if (!cloud) throw new Error('Factory Cloud declaration is missing');
    const translate = (key: string) => key;
    const field = 'new-session-factory-cloud-workspace-id';
    const screen = await renderScreen(<AgentCloudEnvironmentFields environment={cloud.environment}
        savedId="environment:env-before" onSelection={changed} translate={translate} />);
    try {
        expect(screen.findByTestId(field)?.props.value).toBe('env-before');
        await act(async () => screen.pressByTestId('new-session-factory-cloud-target:computer'));
        expect(changed).toHaveBeenLastCalledWith(undefined);
        await act(async () => screen.changeTextByTestId(field, 'comp-42'));
        expect(changed).toHaveBeenLastCalledWith({ savedEnvironmentId: 'computer:comp-42' });
        expect(readAgentCloudHeader(cloud.vendorLink, { v: 1, agentId: 'droid', agent: { source: 'cloud', savedEnvironmentId: 'computer:comp-42' } }, 'factory-retained', translate)).toMatchObject({
            navigation: { url: 'https://app.factory.ai' },
            copy: [{ id: 'id', value: 'factory-retained' }],
        });
    } finally {
        await screen.unmount();
    }
});

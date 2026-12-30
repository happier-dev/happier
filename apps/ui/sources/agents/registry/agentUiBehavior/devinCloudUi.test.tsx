import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import { AgentCloudEnvironmentFields } from '@/components/sessions/new/placement/AgentCloudEnvironmentFields';
import { readAgentCloudHeader } from '../agentCloudDeclarationPresentation';
import { resolveAgentUiBehavior } from '../registryUiBehavior';

it('retains the typed organization while the repository is incomplete and links the retained Session', async () => {
    const change = vi.fn();
    const cloud = resolveAgentUiBehavior('devin').cloud;
    if (!cloud) throw new Error('Devin Cloud declaration is missing');
    const translate = (key: string) => key;
    const screen = await renderScreen(<AgentCloudEnvironmentFields environment={cloud.environment} savedId="" onSelection={change} translate={translate} />);
    try {
        await act(async () => screen.changeTextByTestId('new-session-devin-cloud-organization', 'org-a'));
        expect(change).toHaveBeenLastCalledWith({ savedEnvironmentId: 'org-a/' });
        await act(async () => screen.changeTextByTestId('new-session-devin-cloud-repository', 'owner/repo'));
        expect(change).toHaveBeenLastCalledWith({ savedEnvironmentId: 'org-a/owner/repo' });

        const descriptor = { v: 1, agentId: 'devin', agent: { source: 'cloud', organizationId: 'org-a', repo: 'owner/repo' } } as const;
        expect(readAgentCloudHeader(cloud.vendorLink, descriptor, 'devin-retained', translate)?.navigation?.url).toBe('https://app.devin.ai/sessions/devin-retained');
        expect(readAgentCloudHeader(cloud.vendorLink, descriptor, null, translate)).toBeNull();
    } finally {
        await screen.unmount();
    }
});

import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GITHUB_APP_WEBHOOK_CONTRIBUTION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';

import { standardCleanup } from '@/dev/testkit';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { readHomeChannelAppReturn, recordHomeChannelAppReturn } from '@/components/plugins/homeChannelApps/homeChannelAppReturn';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { useGithubHomeAppReturn } from './useGithubHomeAppReturn';

const { pluginId } = GITHUB_APP_WEBHOOK_CONTRIBUTION_V1;
const TARGET = { machineId: 'computer', materializationId: 'github-on-computer', pluginId };

afterEach(async () => {
    recordHomeChannelAppReturn(null);
    await standardCleanup();
});

describe('coming back from GitHub with this Home’s app approved', () => {
    it('turns the approved installation into the Account’s webhook once', async () => {
        recordHomeChannelAppReturn({ pluginId, installation: JSON.stringify({
            installationId: '123', installationAuthorizationRef: 'approved-once', targetMaterialization: TARGET }) });
        const executeAction = vi.fn(async (_action: string, _input: unknown) => ({
            webhookEndpointId: 'wh_ep_AAAAAAAAAAAAAAAAAAAAAQ', revision: 1, readiness: 'ready',
            publicUrl: 'https://home.test/v1/plugins/webhooks/shared',
        }));
        const hook = await renderHook((ready: boolean) => useGithubHomeAppReturn(executeAction, ready), { initialProps: false });
        // Nothing is spent before the Account that asked is known.
        expect(executeAction).not.toHaveBeenCalled();
        await hook.rerender(true);
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ kind: 'connected' }));
        expect(executeAction).toHaveBeenCalledTimes(1);
        expect(executeAction).toHaveBeenCalledWith('plugin.webhook.endpoint.ensure', expect.objectContaining({
            webhookContribution: GITHUB_APP_WEBHOOK_CONTRIBUTION_V1, targetMaterialization: TARGET, sourceInstanceId: 'github:installation:123',
            setup: { kind: 'githubSharedInstallationV1', installationId: '123', installationAuthorizationRef: 'approved-once' },
        }));
        expect(readHomeChannelAppReturn()).toBeNull();
    });

    it('leaves the approval to the Account that asked for it', async () => {
        const asked = { serverId: 'home-a', accountId: 'account-a' };
        const returned = { pluginId, requestedBy: asked, error: 'github_administrator_mismatch' };
        recordHomeChannelAppReturn(returned);
        const executeAction = vi.fn(async () => null);
        const hook = await renderHook((scope: ServerAccountScope) => useGithubHomeAppReturn(executeAction, true, scope),
            { initialProps: { ...asked, accountId: 'account-b' } });
        expect(hook.getCurrent()).toBeNull();
        expect(readHomeChannelAppReturn()).toEqual(returned);
        await hook.rerender(asked);
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ kind: 'failed', code: 'github_administrator_mismatch' }));
        expect(readHomeChannelAppReturn()).toBeNull();
    });

    it('says why nothing was connected and leaves another app’s approval alone', async () => {
        const executeAction = vi.fn(async () => { throw Object.assign(new Error('refused'), { code: 'installation_conflict' }); });
        const slack = { pluginId: 'happier.channel.slack', installation: 'pending' };
        recordHomeChannelAppReturn(slack);
        const hook = await renderHook(() => useGithubHomeAppReturn(executeAction, true));
        expect(hook.getCurrent()).toBeNull();
        expect(readHomeChannelAppReturn()).toEqual(slack);

        await act(async () => recordHomeChannelAppReturn({ pluginId, error: 'github_administrator_mismatch' }));
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ kind: 'failed', code: 'github_administrator_mismatch' }));

        // Back from changing the app's repositories at GitHub: nothing failed.
        await act(async () => recordHomeChannelAppReturn({ pluginId, error: 'approval_not_started' }));
        expect(hook.getCurrent()).toEqual({ kind: 'back' });
        expect(executeAction).not.toHaveBeenCalled();
    });
});

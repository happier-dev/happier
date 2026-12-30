import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { ScmPullRequestSummarySchema } from '@happier-dev/protocol/scm/pullRequests';
import { createScmNetworkTestHarness } from '@/hooks/session/sourceControl/scmNetworkTestHarness';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({ useRouter: () => ({ push }) }));

const harness = await createScmNetworkTestHarness();
const { renderHook, standardCleanup } = await import('@/dev/testkit');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
const { useTestNextStep } = await import('./useTestNextStep');

const url = 'https://github.com/acme/repo/pull/42';
const pullRequest = ScmPullRequestSummarySchema.parse({
    provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'acme/repo' },
    number: 42, title: 'Visitor version', url, headBranch: 'visitors', baseBranch: 'main', state: 'open',
});
const address = { projectSourceId: 'site-project', environmentId: 'preview' };
const draft = { environmentId: 'preview', key: 'checkout-test', links: {
    session: { id: 's1' }, pullRequest: { url, providerId: 'github' },
} };
const shown = { mounted: true, visible: true, focused: true };
const reads = () => harness.network.requests.filter(request => request.method === RPC_METHODS.SCM_PULL_REQUEST_GET);
const success = (state: 'open' | 'closed' | 'merged' | 'draft') => ({ success: true, pullRequest: { ...pullRequest, state } });
type Props = { address: typeof address; draft: typeof draft; demand: typeof shown };

async function mount(initialProps: Props = { address, draft, demand: shown }) {
    const signedIn = await resolveServerCredentialAccountScope(harness.serverId);
    if (signedIn.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(signedIn);
    expect(lifetime?.scope.accountId).toBe('scm-account');
    return await renderHook((props: Props) => useTestNextStep(lifetime, props.address, props.draft, props.demand), { initialProps });
}

describe('the next step of a visitor test', () => {
    beforeEach(async () => { push.mockClear(); await harness.reset(); });
    afterEach(standardCleanup);
    afterAll(() => harness.dispose());

    it.each([
        ['open', 'pullRequestOpen', '/session/s1/details', { details: 'scmPullRequest' }],
        ['draft', 'pullRequestOpen', '/session/s1/details', { details: 'scmPullRequest' }],
        ['closed', 'closed', '/session/s1', {}],
        ['merged', 'merged', '/deployments/site-project', { deploymentEnvironment: 'preview', deploymentTab: 'history' }],
    ] as const)('reads a %s pull request in the building Session and opens its own destination', async (state, kind, pathname, query) => {
        harness.network.setRpcResponder(async () => success(state));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().kind).toBe(kind));
        expect(reads()).toHaveLength(1);
        expect(reads()[0]?.payload).toMatchObject({ cwd: '/repo', prReference: { url } });
        const step = hook.getCurrent();
        if (!('open' in step)) throw new Error('Expected a navigable step');
        step.open();
        const href = new URL(String(push.mock.calls[0]?.[0]), 'https://app.example.test');
        expect(href.pathname).toBe(pathname);
        expect(Object.fromEntries(href.searchParams)).toMatchObject({ serverId: harness.serverId, ...query });
    });

    it('passes through the source-control owner’s refusal', async () => {
        const refusal = { success: false, errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
            error: 'Repository belongs to another account', providerHint: 'ask-the-repository-owner' };
        harness.network.setRpcResponder(async () => refusal);
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'refused', result: refusal }));
        expect(push).not.toHaveBeenCalled();
    });

    it('shows reading for the first answer and keeps a settled answer across a refocus', async () => {
        let reply: (value: ReturnType<typeof success>) => void = () => { throw new Error('Read was not sent'); };
        harness.network.setRpcResponder(() => new Promise(resolve => { reply = resolve; }));
        const hook = await mount();
        expect(hook.getCurrent().kind).toBe('reading');
        await vi.waitFor(() => expect(reads()).toHaveLength(1));
        await act(async () => reply(success('open')));
        await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('pullRequestOpen'));

        await hook.rerender({ address, draft, demand: { ...shown, focused: false } });
        expect(reads()).toHaveLength(1);
        await hook.rerender({ address, draft, demand: shown });
        await vi.waitFor(() => expect(reads()).toHaveLength(2));
        expect(hook.getCurrent().kind).toBe('pullRequestOpen');
        await act(async () => reply(success('merged')));
        await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('merged'));
    });

    it('drops the answer when the selected Environment changes and leaves the other Environment alone', async () => {
        harness.network.setRpcResponder(async () => success('open'));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('pullRequestOpen'));
        await hook.rerender({ address: { ...address, environmentId: 'production' }, draft, demand: shown });
        expect(hook.getCurrent().kind).toBe('none');
        expect(reads()).toHaveLength(1);
        expect(push).not.toHaveBeenCalled();
    });
});

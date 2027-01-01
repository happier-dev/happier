import { act } from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
    DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { deploymentVersionOriginalRuleV1, type DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm';
import { ScmPullRequestSummarySchema } from '@happier-dev/protocol/scm/pullRequests';
import { createScmNetworkTestHarness } from '@/hooks/session/sourceControl/scmNetworkTestHarness';

import type { UiActionExecutorContext } from '@/sync/ops/actions/defaultActionExecutor';

const { push, pushRetainingCurrent, executeAction } = vi.hoisted(() => ({
    push: vi.fn(),
    pushRetainingCurrent: vi.fn(),
    executeAction: vi.fn<(id: ActionId, input: unknown, context?: UiActionExecutorContext) => Promise<ActionExecuteResult>>(),
}));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({ useRouter: () => ({ push, pushRetainingCurrent }) }));
vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({ execute: executeAction }),
}));

const harness = await createScmNetworkTestHarness();
const { renderHook, standardCleanup } = await import('@/dev/testkit');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { buildApprovalHref } = await import('@/components/approvals/approvalNavigation');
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
const mergeCommitSha = 'a'.repeat(40);
const success = (state: 'open' | 'closed' | 'merged' | 'draft') => ({
    success: true, pullRequest: { ...pullRequest, state, ...(state === 'merged' ? { mergeCommitSha } : {}) },
});
const live = createDeploymentReceiptHeaderV1({ environmentId: address.environmentId });
const running = createDeploymentReceiptHeaderV1({
    environmentId: address.environmentId, id: 'release-running', state: 'running', settledAtMs: undefined,
});
const failed = createDeploymentReceiptHeaderV1({
    environmentId: address.environmentId, id: 'release-failed', state: 'failed',
    requestedAtMs: 2000, startedAtMs: 2001, settledAtMs: 2002,
});
const reason = { phase: 'build', code: 'build_rejected' };
const ok = (result: unknown) => ({ ok: true as const, result });

function deploymentReplies({ latest, serving, investigation = true }: {
    latest?: typeof live;
    serving?: typeof live;
    investigation?: boolean;
} = {}) {
    return async (actionId: ActionId, input: unknown, context?: UiActionExecutorContext): Promise<ActionExecuteResult> => {
        expect(context).toMatchObject({ surface: 'ui', serverId: harness.serverId, expectedAccountId: 'scm-account' });
        switch (actionId) {
            case DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1:
                return ok({
                    ok: true,
                    environment: createDeploymentEnvironmentHeaderV1({ id: address.environmentId, projectSourceId: address.projectSourceId, serverId: harness.serverId }),
                    targetLinks: [{
                        v: 1, id: 'target-link', environmentId: address.environmentId, revision: 1, role: 'runtime',
                        source: { kind: 'host', id: 'ownServer' }, targetKind: 'ownServer',
                        state: serving ? 'deployed' : 'configured', activeDeploymentId: serving?.id,
                        machines: [], members: [], createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
                        contentArtifactId: 'target-artifact', contentHeaderVersion: 1, contentBodyVersion: 1,
                    }],
                });
            case DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1:
                return ok({ ok: true, items: latest ? [latest] : [], nextCursor: null });
            case DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1: {
                const receipt = [latest, serving].find(row => row?.id === (input as { deploymentId: string }).deploymentId);
                if (!receipt) throw new Error('Unexpected receipt requested');
                return ok({
                    ok: true, deployment: receipt,
                    ...(investigation ? { investigation: {
                        source: { kind: 'repository', projectSourceId: address.projectSourceId, sourceRevision: 1, sha: mergeCommitSha },
                        sourceLabel: { kind: 'repository', sha: mergeCommitSha },
                    } } : {}),
                    ...(receipt.state === 'failed' ? { failureSummary: reason } : {}),
                });
            }
            case 'scm.pullRequest.get':
                expect(context).toMatchObject({ defaultSessionId: 's1', externalActionTarget: { kind: 'session', sessionId: 's1' } });
                expect(input).toMatchObject({ sessionId: 's1', prReference: { url } });
                return ok(success('merged'));
            default:
                throw new Error(`Unexpected action ${actionId}`);
        }
    };
}

function expectDeploymentDestination(query: Record<string, string>) {
    const href = new URL(String(push.mock.lastCall?.[0]), 'https://app.example.test');
    expect(href.pathname).toBe('/deployments/site-project');
    expect(Object.fromEntries(href.searchParams)).toMatchObject({
        serverId: harness.serverId, deploymentEnvironment: address.environmentId, ...query,
    });
}

function wake(environmentId = address.environmentId) {
    const { entityId } = buildDeploymentAccountChangeV1({ ...address, environmentId, deploymentId: running.id, revision: 2 });
    publishHomeAccountChange(harness.serverId, [entityId], { changeKinds: ['account'], source: 'socket' });
}
type Props = { address: typeof address; draft: typeof draft & { serving?: DeploymentVersionServingV1 }; demand: typeof shown };

async function mount(initialProps: Props = { address, draft, demand: shown }, onStart?: () => void) {
    const signedIn = await resolveServerCredentialAccountScope(harness.serverId);
    if (signedIn.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(signedIn);
    expect(lifetime?.scope.accountId).toBe('scm-account');
    return await renderHook((props: Props) => useTestNextStep(lifetime, props.address, props.draft, props.demand, onStart), { initialProps });
}

describe('the next step of a visitor test', () => {
    beforeEach(async () => {
        push.mockClear();
        pushRetainingCurrent.mockClear();
        executeAction.mockReset();
        executeAction.mockImplementation(deploymentReplies());
        await harness.reset();
    });
    afterEach(standardCleanup);
    afterAll(() => harness.dispose());

    it.each([
        ['open', 'pullRequestOpen', '/session/s1/details', { details: 'scmPullRequest' }],
        ['draft', 'pullRequestOpen', '/session/s1/details', { details: 'scmPullRequest' }],
        ['closed', 'closed', '/session/s1', {}],
    ] as const)('reads a %s pull request in the building Session and opens its own destination', async (state, kind, pathname, query) => {
        harness.network.setRpcResponder(async () => success(state));
        const hook = await mount();
        await vi.waitFor(() => expect(hook.getCurrent().kind).toBe(kind));
        expect(reads()).toHaveLength(1);
        expect(executeAction).not.toHaveBeenCalled();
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
        await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('not_deployed'));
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

    describe('the deployment evidence after a visitor test merges', () => {
        beforeEach(() => {
            harness.network.setRpcResponder(async () => success('merged'));
        });

        it('opens the Environment deploy flow and offers no start when the merge has no deployment', async () => {
            const hook = await mount(undefined, vi.fn());
            await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('not_deployed'));
            const step = hook.getCurrent();
            if (step.kind !== 'not_deployed') throw new Error('Expected no deployment');
            expect(step).not.toHaveProperty('start');
            step.openDeployment();
            expectDeploymentDestination({ deploymentTab: 'overview' });
        });

        it.each([
            { kind: 'running', options: { latest: running }, receipt: running, fields: {} },
            { kind: 'failed', options: { latest: failed }, receipt: failed, fields: { reason } },
            { kind: 'cannot_compare', options: { latest: live, serving: live, investigation: false }, receipt: live, fields: {} },
        ] as const)('opens the receipt from the $kind result', async ({ kind, options, receipt, fields }) => {
            executeAction.mockImplementation(deploymentReplies(options));
            const hook = await mount();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind, receipt, ...fields }));
            const step = hook.getCurrent();
            if (step.kind !== 'running' && step.kind !== 'failed' && step.kind !== 'cannot_compare') {
                throw new Error('Expected a receipt destination');
            }
            step.openReceipt();
            expectDeploymentDestination({ deployment: receipt.id });
        });

        it('starts on the live receipt and keeps evidence of a newer failure alongside it', async () => {
            executeAction.mockImplementation(deploymentReplies({ latest: failed, serving: live }));
            const onStart = vi.fn();
            const hook = await mount(undefined, onStart);
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({
                kind: 'deployed', receipt: live, commitSha: mergeCommitSha, relation: 'exact',
                newerFailure: { receipt: failed, reason },
            }));
            const step = hook.getCurrent();
            if (step.kind !== 'deployed') throw new Error('Expected a deployed step');
            step.openReceipt();
            expectDeploymentDestination({ deployment: live.id });
            expect(step.start).toBeTypeOf('function');
            step.start?.();
            expect(onStart).toHaveBeenCalledOnce();
        });

        it.each([1000, 3000])('uses a merge after the previous test began (%s)', async (mergedAtMs) => {
            const onStart = vi.fn();
            const previousStart = 2000;
            const serving: DeploymentVersionServingV1 = {
                originalVersionId: 'original',
                versions: ['original', 'first-design', 'new-design'].map(id => ({ id, value: { kind: 'branch', name: id } })),
                rules: [deploymentVersionOriginalRuleV1('original')],
                allowedOrigins: [],
                test: {
                    id: 'earlier-test', ruleId: 'original', shares: [{ versionId: 'original', percent: 50 }, { versionId: 'first-design', percent: 50 }],
                    allocationRevision: 1, round: 1, startedAtMs: previousStart, newVisitorsUntilMs: null, resultOnMs: null,
                    state: 'kept', endedAtMs: 2500, keptVersionId: 'first-design',
                },
            };
            harness.network.setRpcResponder(async () => ({
                success: true,
                pullRequest: { ...pullRequest, state: 'merged', mergeCommitSha, mergedAtMs },
            }));
            executeAction.mockImplementation(deploymentReplies({ latest: live, serving: live }));
            const hook = await mount({ address, draft: { ...draft, serving }, demand: shown }, onStart);
            const expected = mergedAtMs > previousStart ? 'deployed' : 'unknown';
            await vi.waitFor(() => expect(hook.getCurrent().kind).toBe(expected));
            // The earlier pull request says nothing about the new code; the page says so beside Start.
            if (expected === 'unknown') expect(executeAction).not.toHaveBeenCalled();
            hook.getCurrent().start?.();
            expect(onStart).toHaveBeenCalledOnce();
        });

        it('passes through the deployment refusal and re-reads on retry', async () => {
            const refusal = { ok: false, error: 'deployment_access_denied' };
            executeAction.mockResolvedValueOnce(ok(refusal));
            const hook = await mount();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'deploymentRefused', result: refusal }));
            const step = hook.getCurrent();
            if (step.kind !== 'deploymentRefused') throw new Error('Expected a typed refusal');
            await act(async () => step.retry());
            await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('not_deployed'));
        });

        it('preserves a building Session refusal with extra provider metadata and can retry', async () => {
            const refusal = {
                success: false,
                errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE,
                error: 'The building Session’s Machine is unavailable',
                kind: 'provider_unavailable',
            };
            const runningReplies = deploymentReplies({ latest: running });
            executeAction.mockImplementation((actionId, input, context) => actionId === 'scm.pullRequest.get'
                ? Promise.resolve(ok(refusal))
                : runningReplies(actionId, input, context));
            const hook = await mount();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'deploymentRefused', result: refusal }));
            const step = hook.getCurrent();
            if (step.kind !== 'deploymentRefused') throw new Error('Expected the building Session refusal');
            executeAction.mockImplementation(runningReplies);
            await act(async () => step.retry());
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'running', receipt: running }));
        });

        it('opens the approval returned by the Action owner', async () => {
            const approval = { kind: 'approval_request_created', artifactId: 'request-approval', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 };
            executeAction.mockResolvedValueOnce(ok(approval));
            const hook = await mount();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject(approval));
            const step = hook.getCurrent();
            if (step.kind !== 'approval_request_created') throw new Error('Expected an approval');
            step.openApproval();
            expect(pushRetainingCurrent).toHaveBeenCalledWith(buildApprovalHref(approval.artifactId, harness.serverId));
        });

        it('refreshes for the selected Environment’s deployment push and when shown again', async () => {
            const hook = await mount();
            await vi.waitFor(() => expect(hook.getCurrent().kind).toBe('not_deployed'));
            executeAction.mockClear();
            executeAction.mockImplementation(deploymentReplies({ latest: running }));
            await act(async () => wake('production'));
            expect(executeAction).not.toHaveBeenCalled();
            await act(async () => wake());
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'running', receipt: running }));

            await hook.rerender({ address, draft, demand: { ...shown, visible: false } });
            executeAction.mockClear();
            executeAction.mockImplementation(deploymentReplies({ latest: live, serving: live }));
            await act(async () => wake());
            expect(executeAction).not.toHaveBeenCalled();
            await hook.rerender({ address, draft, demand: shown });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ kind: 'deployed', receipt: live }));
        });

        it('drops evidence still in flight when the selected Environment changes', async () => {
            let reply: ((result: ActionExecuteResult) => void) | undefined;
            executeAction.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
            const hook = await mount();
            await vi.waitFor(() => expect(reply).toBeTypeOf('function'));
            const approval = { kind: 'approval_request_created', artifactId: 'production-approval', actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 };
            executeAction.mockResolvedValueOnce(ok(approval));
            await hook.rerender({
                address: { ...address, environmentId: 'production' },
                draft: { ...draft, environmentId: 'production' },
                demand: shown,
            });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject(approval));
            await act(async () => reply?.(ok({ ...approval, artifactId: 'preview-approval' })));
            expect(hook.getCurrent()).toMatchObject(approval);
        });
    });
});

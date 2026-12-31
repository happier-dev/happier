import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    DEPLOYMENT_DEPLOY_ACTION_ID_V1, DEPLOYMENT_ROLLBACK_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentApprovalReviewV1Schema } from '@happier-dev/protocol/deployments/deploymentReviewV1';
import type { DeploymentVersionReadableItemV1, DeploymentVersionServingV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';
import type { useDeploymentReleaseGap as UseReleaseGap } from './useDeploymentReleaseGap';

const frontDoor = vi.hoisted(() => ({ execute: null as null | ((...args: never[]) => unknown) }));
// The Git answers come from the computer that has the code: the front door is the transport to it.
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    return { ...original, createFrontDoorActionExecute: (...made: Parameters<typeof original.createFrontDoorActionExecute>) => {
        const real = original.createFrontDoorActionExecute(...made);
        const execute: typeof real = (...args) => frontDoor.execute
            ? (frontDoor.execute as unknown as typeof real)(...args)
            : real(...args);
        return execute;
    } };
});
installApprovalCommonModuleMocks({
    text: async () => await vi.importActual('@/text'),
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module,
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { renderHook, renderScreen, standardCleanup, act } = await import('@/dev/testkit');
const { confirmActionReview } = await import('./ActionConfirmationReview');
const { ModalProvider } = await import('@/modal');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useDeploymentReleaseGap } = await import('./useDeploymentReleaseGap');
const { DeploymentRequestFacts, readDeploymentRequest } = await import('./DeploymentRequestFacts');

const environmentId = 'production';
const projectSourceId = 'shop-project';
const environmentPath = '/v1/deployments/environments/' + environmentId;
const environmentReads = () => homes.requests.filter(({ method, path, serverUrl }) =>
    method === 'GET' && new URL(path, serverUrl).pathname === environmentPath);
const reviewedSha = 'b'.repeat(40);
const mergeSha = 'a'.repeat(40);
const sessionId = 'build-session';
const url = 'https://github.com/acme/shop/pull/42';
const revisionRange = { kind: 'revisionRange', baseOid: mergeSha, headOid: reviewedSha };
const reviewed = DeploymentApprovalReviewV1Schema.parse({
    platformRollback: {
        environment: { id: environmentId, name: 'Production' },
        revision: { kind: 'repository', sha: reviewedSha },
        replaces: { deploymentId: 'live', revision: { kind: 'repository', sha: 'c'.repeat(40) } },
        platformName: 'Hosting', providerResourceId: 'app', providerEnvironment: 'Production', data: 'keep',
    },
    providerReview: {},
});
if (!('platformRollback' in reviewed)) throw new Error('Expected rollback review');

const source = { platformRollback: reviewed.platformRollback, providerReview: reviewed.providerReview };
const review = source.platformRollback;
const ok = (result: unknown) => ({ ok: true as const, result });
type Execute = NonNullable<Parameters<typeof UseReleaseGap>[1]>;

function git(range: () => Promise<ActionExecuteResult>, mergeCommitSha = mergeSha): ReturnType<typeof vi.fn<Execute>> {
    return vi.fn<Execute>(async (id, input, context) => {
        expect(context).toMatchObject({
            expectedAccountId: 'approver', defaultSessionId: sessionId,
            externalActionTarget: { kind: 'session', sessionId },
        });
        if (id === 'scm.pullRequest.get') {
            expect(input).toMatchObject({ sessionId, prReference: { url } });
            return ok({ success: true, pullRequest: {
                number: 42, title: 'Visitor version', url,
                provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com', nameWithOwner: 'acme/shop' },
                headBranch: 'build-versions', baseBranch: 'main', state: 'merged', mergeCommitSha,
            } });
        }
        expect(id).toBe('scm.log.list');
        expect(input).toMatchObject({ revisionRange });
        return await range();
    });
}

const rangeReply = (graphRelation: 'forward' | 'diverged', historyComplete = true) => ok({
    success: true, entries: [], revisionRange: { ...revisionRange, graphRelation, historyComplete, totalCount: 0 },
});

type Row = { key: string; kind?: 'page' | 'number' | 'text'; off?: boolean; running?: boolean; noSession?: boolean; otherEnvironment?: boolean };

async function home(rows: readonly Row[]): Promise<ServerAccountScopeLifetime> {
    const accountId = 'approver';
    const serverIdentityId = `srv_${'9'.repeat(32)}`;
    const serverId = await homes.addHome({
        name: 'Versions', serverUrl: 'https://release-gap.test', serverIdentityId,
        accountId, currentAccount: true, accountEncryptionMode: 'plain',
    });
    const writer = await captureLazyActionAccountContext(serverId);
    const items: DeploymentVersionReadableItemV1[] = [];
    try {
        for (const row of rows) {
            const id = row.otherEnvironment ? 'preview' : environmentId;
            const title = 'Flag ' + row.key;
            const { artifactId, revision } = await writer.createArtifactDocument({
                header: { environmentId: id, kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title },
                body: JSON.stringify({ title, sentence: null, choices: [{ id: 'b', name: 'Better', sentence: null }],
                    links: { ...(row.noSession ? {} : { session: { id: sessionId } }), pullRequest: { url, providerId: 'github' } } }),
            });
            const values = {
                branch: { kind: 'branch', name: 'variant-b' },
                page: { kind: 'page', address: 'https://page.test/revision' },
                number: { kind: 'number', number: 3 },
                text: { kind: 'text', text: 'better' },
            } as const;
            const serving: DeploymentVersionServingV1 = {
                allowedOrigins: [], originalVersionId: 'a',
                versions: [{ id: 'a', value: { kind: 'branch', name: 'original' } }, { id: 'b', value: values[row.kind ?? 'branch'] }],
                rules: [{ id: 'all', kind: 'everyone', versionId: 'b', off: row.off ?? false }],
                test: row.running ? {
                    id: 'test', ruleId: 'all', shares: [{ versionId: 'a', percent: 50 }, { versionId: 'b', percent: 50 }],
                    allocationRevision: 1, round: 1, startedAtMs: 1, newVisitorsUntilMs: null, resultOnMs: null,
                    state: 'running', endedAtMs: null, keptVersionId: null,
                } : null,
            };
            items.push({ environmentId: id, environmentName: id, production: id === environmentId, key: row.key,
                revision: 1, serving, content: { artifactId, ...revision }, changedAtMs: 1, lastAskedOnDay: null, mayChange: true,
            });
        }
    } finally { writer.dispose(); }
    homes.answer(serverId, environmentPath, { body: { ok: true, targetLinks: [],
        environment: createDeploymentEnvironmentHeaderV1({ id: environmentId, serverId: serverIdentityId, projectSourceId }),
    } });
    homes.answer(serverId, DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, { select: input => {
        expect(input).toMatchObject({ projectSourceId });
        return { body: { items } };
    } });
    return { scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
}

describe('visitor versions in a release review', () => {
    beforeEach(() => homes.reset());
    afterEach(standardCleanup);

    it.each([1, 20])('names the missing code version across %s flags with one PR and one Git comparison', async count => {
        const flags = Array.from({ length: count }, (_, index) => ({ key: String(index), running: index === 0, off: index === 0 }));
        const lifetime = await home([
            ...flags, { key: 'off', off: true }, { key: 'text', kind: 'text' }, { key: 'number', kind: 'number' },
            { key: 'page', kind: 'page', running: true }, { key: 'other', otherEnvironment: true },
        ]);
        const execute = git(async () => rangeReply('diverged'));
        const hook = await renderHook((open: boolean) => useDeploymentReleaseGap({
            lifetime, open, actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, review: { ...review },
        }, execute), { initialProps: true });
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({
            unknown: 0, checked: count, missing: flags.map(flag => ({ flagName: 'Flag ' + flag.key, versionName: 'Better', runningTest: flag.running })),
        }));
        await hook.rerender(true);
        expect(execute.mock.calls.map(([id]) => id)).toEqual(['scm.pullRequest.get', 'scm.log.list']);
        expect(environmentReads()).toHaveLength(1);
        expect(homes.requestsFor(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toHaveLength(1);
        await hook.rerender(false);
        expect(hook.getCurrent()).toBeNull();
        await hook.rerender(true);
        await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(4));
        expect(environmentReads()).toHaveLength(2);
        expect(homes.requestsFor(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toHaveLength(2);
    });

    it.each(['forward', 'equal', 'incomplete', 'refused', 'no session'] as const)('handles %s with the reviewed SHA', async status => {
        const lifetime = await home([{ key: 'checkout', noSession: status === 'no session' }]);
        const execute = git(async () => status === 'refused'
            ? { ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' }
            : rangeReply('forward', status !== 'incomplete'), status === 'equal' ? reviewedSha : mergeSha);
        const hook = await renderHook(() => useDeploymentReleaseGap({
            lifetime, open: true, actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, redeployToOlderRevision: true, review,
        }, execute));
        const unknown = status === 'forward' || status === 'equal' ? 0 : 1;
        await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ missing: [], unknown, checked: 1 }));
        expect(execute).toHaveBeenCalledTimes(status === 'no session' ? 0 : status === 'equal' ? 1 : 2);
    });

    it('sends zero Actions for an ordinary release even when its review has a pinned SHA', async () => {
        const lifetime = await home([{ key: 'checkout' }]);
        const execute = git(async () => rangeReply('diverged'));
        const hook = await renderHook(() => useDeploymentReleaseGap({
            lifetime, open: true, actionId: DEPLOYMENT_DEPLOY_ACTION_ID_V1, review,
        }, execute));
        expect(hook.getCurrent()).toBeNull();
        expect(execute).not.toHaveBeenCalled();
        expect(environmentReads()).toHaveLength(0);
        expect(homes.requestsFor(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toHaveLength(0);
    });

    it('allows approval while the real comparison reader has a pending Git reply', async () => {
        const lifetime = await home([{ key: 'checkout', running: true }]);
        const pending = createDeferred<ActionExecuteResult>();
        const execute = git(() => pending.promise);
        function Details() {
            useDeploymentReleaseGap({ lifetime, open: true, actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, review }, execute);
            return null;
        }
        const screen = await renderScreen(<ModalProvider />);
        let answer: Promise<boolean> | undefined;
        await act(async () => {
            answer = confirmActionReview({
                actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, actionArgs: { environmentId, deploymentId: 'older' },
                preview: { deploymentReview: source }, title: 'Roll back?', summary: null, confirmLabel: 'Roll back',
                irreversible: false, serverId: lifetime.scope.serverId, renderDetails: () => <Details />,
            });
        });
        try {
            await vi.waitFor(() => expect(execute.mock.calls.at(-1)?.[0]).toBe('scm.log.list'));
            const approval = 'actions.confirmation-review.decision-approve';
            await vi.waitFor(() => expect(screen.findByTestId(approval)).not.toBeNull());
            await screen.pressByTestIdAsync(approval);
            await expect(answer).resolves.toBe(true);
        } finally {
            await act(async () => pending.resolve(rangeReply('diverged')));
            await screen.unmount();
        }
    });
});

describe('what a person reads before an older release goes back online', () => {
    beforeEach(async () => {
        await homes.reset();
        await (await import('@/text')).preloadTranslations('en');
    });
    afterEach(() => {
        frontDoor.execute = null;
        standardCleanup();
    });

    const request = { actionId: DEPLOYMENT_ROLLBACK_ACTION_ID_V1, actionArgs: { environmentId, deploymentId: 'older' }, preview: { deploymentReview: source } } as const;
    const block = 'approvals.deployment-review.releaseGap';
    async function page(rows: readonly Row[], execute: Execute, decided = false) {
        const lifetime = await home(rows);
        frontDoor.execute = execute as never;
        const reading = readDeploymentRequest(request as never);
        if (!reading) throw new Error('Expected a rollback review');
        return await renderScreen(<DeploymentRequestFacts reading={reading} request={request as never}
            serverId={lifetime.scope.serverId} testID="approvals" decided={decided} />);
    }

    it('names the version that is missing, and nothing about results while no test runs', async () => {
        const screen = await page([{ key: 'checkout' }], git(async () => rangeReply('diverged')));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('This release doesn’t include Better for “Flag checkout”.'));
        expect(screen.getTextContent()).not.toContain('gap in');
        expect(screen.findByTestId(`${block}.all`)).toBeNull();
    });

    it('says the results get a gap while a test runs, also in the direct confirmation, which never waits for it', async () => {
        const lifetime = await home([{ key: 'checkout', running: true }]);
        const pending = createDeferred<ActionExecuteResult>();
        frontDoor.execute = git(() => pending.promise) as never;
        const screen = await renderScreen(<ModalProvider />);
        let answer: Promise<boolean> | undefined;
        await act(async () => {
            answer = confirmActionReview({ ...request, title: 'Roll back?', summary: null, confirmLabel: 'Roll back',
                irreversible: false, serverId: lifetime.scope.serverId });
        });
        const approve = 'actions.confirmation-review.decision-approve';
        await vi.waitFor(() => expect(vi.mocked(frontDoor.execute!)).toHaveBeenCalledTimes(2));
        expect(screen.findByTestId(approve)?.props.disabled).not.toBe(true);
        expect(screen.getTextContent()).toContain('Checking which flag versions this release includes…');
        expect(screen.getTextContent()).not.toContain('Flag checkout');
        await act(async () => pending.resolve(rangeReply('diverged')));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('This change leaves a gap in the results for “Flag checkout”.'));
        expect(screen.getTextContent()).toContain('This release doesn’t include Better for “Flag checkout”.');
        await screen.pressByTestIdAsync(approve);
        await expect(answer).resolves.toBe(true);
        await screen.unmount();
    });

    it('says quietly what it could not check, without calling any version gone', async () => {
        const screen = await page([{ key: 'checkout' }, { key: 'prices' }],
            git(async () => ({ ok: false, errorCode: 'action_forbidden', error: 'action_forbidden' })));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Couldn’t check whether this release includes 2 flag versions.'));
        expect(screen.getTextContent()).not.toContain('doesn’t include');
    });

    it('raises nothing when every version is in the release, and reads nothing once it is decided', async () => {
        const execute = git(async () => rangeReply('forward'));
        const screen = await page([{ key: 'checkout' }], execute);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('This release includes every flag version people see now.'));
        expect(screen.getTextContent()).not.toContain('doesn’t include');
        await screen.unmount();
        await homes.reset();
        await page([{ key: 'checkout' }], execute, true);
        await act(async () => {});
        expect(execute).toHaveBeenCalledTimes(2);
    });

    it('says nothing at all when no flag shows anybody a version from the code', async () => {
        const execute = git(async () => rangeReply('diverged'));
        const screen = await page([{ key: 'off', off: true }, { key: 'words', kind: 'text' }], execute);
        await vi.waitFor(() => expect(homes.requestsFor(DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1)).toHaveLength(1));
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(screen.getTextContent()).not.toContain('doesn’t include');
        expect(screen.findByTestId(`${block}.quiet`)).toBeNull();
        expect(execute).not.toHaveBeenCalled();
    });

    it('counts twenty flags, names the running test first, and opens the rest from the count', async () => {
        const rows = Array.from({ length: 20 }, (_, index) => ({ key: `n${index}`, running: index === 12 }));
        const screen = await page(rows, git(async () => rangeReply('diverged')));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('This release doesn’t include the versions of 20 flags.'));
        const named = () => rows.map((_, index) => index).filter(index => screen.getTextContent().includes(`“Flag n${index}”`));
        expect(named()).toEqual([0, 1, 12]);
        expect(screen.getTextContent()).toContain('Better for “Flag n12”. This leaves a gap in its results.');
        await screen.pressByTestIdAsync(`${block}.all`);
        expect(named()).toHaveLength(20);
        expect(screen.findByTestId(`${block}.all`)).toBeNull();
    });
});

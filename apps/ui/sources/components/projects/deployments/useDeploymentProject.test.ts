import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { act, renderHook } from '@/dev/testkit/hooks/renderHook';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createRenderCommitCounter, useRenderCommitCounter } from '@/dev/testkit/performance/counts';
import { waitForTestEvent } from '@/dev/testkit/hooks/waitForTestEvent';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { buildDeploymentAccountChangeV1, readDeploymentAccountChangeV1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { useDeploymentActivity, useDeploymentAttemptHistory, useDeploymentCollection, useDeploymentEnvironment,
    useDeploymentEnvironmentDomains, useDeploymentReceipt, useReceiptRead } from './useDeploymentReads';
import { ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { VisibleModalIdContext } from '@/modal/context/ModalContentIdContext';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { useActiveDeploymentAccountLifetime, useDeploymentProject, useDeploymentProjectRoute, useDeploymentInventory,
    useDeploymentAccountController, useServicesDeploymentInventory } = await import('./useDeploymentProject');
const { useEnvironmentRecord } = await import('./useEnvironmentName');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { publishHomeAccountChange, publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { storage } = await import('@/sync/domains/state/storage');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

describe('deployment ProjectSource scope', () => {
    beforeEach(() => homes.reset());
    afterEach(() => standardCleanup());

    it('refreshes sibling Environment readers after saving Variables without waiting for the Home feed', async () => {
        const homeId = `srv_${'4'.repeat(32)}`;
        const serverId = await homes.addHome({ name: 'Variable save', serverUrl: 'https://variable-save.test',
            serverIdentityId: homeId, accountId: 'alice', currentAccount: true });
        const account = await captureLazyActionAccountContext(serverId);
        const detail = createDeploymentEnvironmentDetailV1({
            environment: createDeploymentEnvironmentHeaderV1({ serverId: homeId, projectSourceId: 'source-variables',
                owner: { kind: 'account', accountId: 'alice' } }),
        });
        const original = detail.environment;
        const environmentPath = `/v1/deployments/environments/${original.id}`;
        await account.createArtifactDocument({
            artifactId: original.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
            body: JSON.stringify(detail.content),
        });
        let saved = original;
        homes.answer(serverId, environmentPath, {
            select: () => ({ body: { ok: true, environment: saved, targetLinks: [] } }),
        });
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.bindings.set',
            machineId: original.controllerMachineId, tokenEpoch: 0,
            execute: () => {
                saved = { ...original, revision: original.revision + 1 };
                return { ok: true, environmentId: saved.id, revision: saved.revision };
            } });
        const demand = { mounted: true, visible: true, focused: true };
        const hook = await renderHook(() => {
            const project = useDeploymentProjectRoute(serverId, original.projectSourceId, demand);
            return { actions: project.actions, read: useDeploymentEnvironment(project.controller, original.id, demand) };
        });
        try {
            await vi.waitFor(() => {
                const { snapshot } = hook.getCurrent().read;
                expect(snapshot, JSON.stringify({ failure: snapshot.failure?.code,
                    reads: homes.requests.filter(request => request.path.includes('/deployments/')).map(request => request.path) }))
                    .toMatchObject({ status: 'ready', value: { environment: { revision: original.revision } } });
            });
            await act(async () => {
                const result = await hook.getCurrent().actions!.setBindings({ environmentId: original.id,
                    expectedRevision: original.revision, remove: [], set: [createDeploymentSecretVariableBindingV1({ name: 'TOKEN', phase: 'runtime',
                        resourceId: 'ref', resourceRevision: 1 })] });
                expect(result).toMatchObject({ ok: true, revision: original.revision + 1 });
            });
            await vi.waitFor(() => expect(hook.getCurrent().read.snapshot.value?.environment.revision).toBe(saved.revision));
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('opens the Team Project and retained details after an Environment loses its settings', async () => {
        const serverId = await homes.addHome({ name: 'Team Project', serverUrl: 'https://team-deployment.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const healthy = createDeploymentEnvironmentHeaderV1({ id: 'healthy-environment', serverId,
            owner: { kind: 'team', teamId: 'team' }, runtimeTargetLinkId: undefined });
        const ended = createDeploymentEnvironmentHeaderV1({
            ...healthy, id: 'ended-environment', contentArtifactId: null, deletedAtMs: 2000, revision: 2,
        });
        const content = { ...createDeploymentEnvironmentDetailV1().content, name: 'Healthy Environment' };
        await account.createArtifactDocument({ artifactId: healthy.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
        const listPath = '/v1/deployments/environments';
        homes.answer(serverId, listPath, { select: (_body, request) => ({ body: {
            ok: true, nextCursor: null,
            items: new URL(request.url).searchParams.get('includeDeleted') === 'true' ? [healthy, ended] : [healthy],
        } }) });
        for (const environment of [healthy, ended]) {
            homes.answer(serverId, `${listPath}/${environment.id}`, { body: { ok: true, environment, targetLinks: [] } });
        }
        const demand = { mounted: true, visible: true, focused: true };
        const hook = await renderHook(() => {
            const { controller } = useDeploymentProject(account.accountLifetime, healthy.projectSourceId, demand);
            return {
                active: useDeploymentCollection(controller, demand),
                history: useDeploymentCollection(controller, demand, { includeDeleted: true }),
                healthy: useDeploymentEnvironment(controller, healthy.id, demand),
                ended: useDeploymentEnvironment(controller, ended.id, demand),
            };
        });
        try {
            await vi.waitFor(() => {
                const state = hook.getCurrent();
                expect(state.active.snapshot).toMatchObject({ status: 'ready', value: {
                    items: [{ environment: { id: healthy.id }, title: content.name }],
                } });
                expect(state.history.snapshot).toMatchObject({ status: 'ready', value: { items: [
                    expect.objectContaining({ environment: expect.objectContaining({ id: healthy.id }), title: content.name }),
                    expect.objectContaining({ environment: expect.objectContaining({ id: ended.id, deletedAtMs: ended.deletedAtMs }) }),
                ] } });
                expect(state.healthy.snapshot).toMatchObject({ status: 'ready', value: { content: { name: content.name } } });
                expect(state.ended.snapshot).toMatchObject({ status: 'ready', value: { environment: ended, content: null } });
            });
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('routes durable receipt revisions to the exact read without duplicating an already visible revision', async () => {
        const serverId = await homes.addHome({ name: 'Receipt catch-up', serverUrl: 'https://receipt-catch-up.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        let receipt = createDeploymentReceiptHeaderV1({ environmentId: environment.id, contentArtifactId: null, revision: 3 });
        const path = `/v1/deployments/receipts/${receipt.id}`;
        homes.answer(serverId, path, { select: () => ({ body: { ok: true, deployment: receipt } }) });
        const demand = { mounted: true, visible: true, focused: true };
        const hook = await renderHook(() => {
            const project = useDeploymentProject(account.accountLifetime, environment.projectSourceId, demand);
            return useReceiptRead(project.controller, environment.id, receipt.id, demand);
        });
        const reads = () => homes.requests.filter(request => request.path.split('?')[0] === path).length;
        const wake = async (revision: number) => {
            const change = buildDeploymentAccountChangeV1({ projectSourceId: environment.projectSourceId,
                environmentId: environment.id, deploymentId: receipt.id, revision });
            await act(async () => { void publishHomeAccountChange(serverId, [change.entityId], {
                feedPageConsumed: true, changeKinds: ['account'], entityRevisions: { [change.entityId]: revision },
            }); });
        };
        try {
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.value?.deployment.revision).toBe(3));
            await wake(3);
            expect(reads()).toBe(1);
            receipt = { ...receipt, revision: 4 };
            await wake(4);
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.value?.deployment.revision).toBe(4));
            expect(reads()).toBe(2);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('refreshes running attempt History when the durable settlement revision is already in the exact receipt', async () => {
        const accountId = 'alice';
        const homeId = `srv_${'c'.repeat(32)}`;
        const secret = new Uint8Array(32).fill(23);
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }),
            secret: encodeBase64(secret, 'base64url') };
        const serverId = await homes.addHome({ name: 'Encrypted settlement', serverUrl: 'https://deployment-settlement.test',
            serverIdentityId: homeId, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        homes.answer(serverId, '/v1/account/encryption/currentness', {
            body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId, secret }),
        });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId } });
        const running = createDeploymentReceiptHeaderV1({ environmentId: environment.id, state: 'running', settledAtMs: undefined });
        const { content } = createDeploymentReceiptDetailV1();
        await account.createArtifactDocument({ artifactId: running.contentArtifactId!,
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deploy' }, body: JSON.stringify(content) });
        let receipt = running;
        const historyPath = `/v1/deployments/environments/${environment.id}/deployments`;
        const receiptPath = `/v1/deployments/receipts/${receipt.id}`;
        const demand = { mounted: true, visible: true, focused: true };
        const historyStarted = createDeferred<void>();
        const releaseHistory = createDeferred<void>();
        const releaseReceipt = createDeferred<void>();
        let holdResponses = false;
        homes.answer(serverId, historyPath, { select: () => {
            const body = { ok: true, items: [receipt], nextCursor: null };
            if (!holdResponses) return { body };
            historyStarted.resolve();
            return { body, respondAfter: releaseHistory.promise };
        } });
        homes.answer(serverId, receiptPath, { select: async () => {
            if (holdResponses) await releaseReceipt.promise;
            return { body: { ok: true, deployment: receipt } };
        } });
        const hook = await renderHook(() => {
            const { controller } = useDeploymentProject(account.accountLifetime, environment.projectSourceId, demand);
            return { history: useDeploymentAttemptHistory(controller, environment.id, demand),
                exact: useReceiptRead(controller, environment.id, receipt.id, demand) };
        });
        const latestAttempt = () => hook.getCurrent().history.snapshot.value?.items[0];
        const requestsTo = (path: string) => homes.requests.filter(request => request.path.split('?')[0] === path).length;
        try {
            await vi.waitFor(() => {
                expect(latestAttempt()).toMatchObject({ state: 'running', revision: 1 });
                expect(hook.getCurrent().exact.snapshot.value?.deployment.revision).toBe(1);
            });
            receipt = { ...running, revision: 2 };
            holdResponses = true;
            await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected' }));
            await historyStarted.promise;
            receipt = { ...running, state: 'running_unverified', revision: 3, settledAtMs: 2000 };
            await act(async () => releaseReceipt.resolve());
            await vi.waitFor(() => expect(hook.getCurrent().exact.snapshot.value?.deployment.state).toBe('running_unverified'));
            holdResponses = false;
            await act(async () => releaseHistory.resolve());
            await vi.waitFor(() => expect(latestAttempt()).toMatchObject({ state: 'running', revision: 2 }));

            const change = buildDeploymentAccountChangeV1({ projectSourceId: environment.projectSourceId,
                environmentId: environment.id, deploymentId: receipt.id, revision: receipt.revision });
            await act(async () => publishHomeAccountChange(serverId, [change.entityId], {
                feedPageConsumed: true, changeKinds: ['account'], entityRevisions: { [change.entityId]: receipt.revision },
            }));
            await vi.waitFor(() => expect(latestAttempt()).toMatchObject({ state: 'running_unverified', revision: 3 }));
            expect(requestsTo(historyPath)).toBe(3);
            expect(requestsTo(receiptPath)).toBe(2);
        } finally {
            releaseHistory.resolve();
            releaseReceipt.resolve();
            await hook.unmount();
            account.dispose();
        }
    });

    it('keeps the settlement refresh through a transient network failure', async () => {
        const serverId = await homes.addHome({ name: 'Settlement recovery', serverUrl: 'https://deployment-settlement-recovery.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        let receipt = createDeploymentReceiptHeaderV1({ environmentId: environment.id, contentArtifactId: null,
            state: 'running', settledAtMs: undefined });
        const path = `/v1/deployments/environments/${environment.id}/deployments`;
        let interruptNextRead = false;
        homes.answer(serverId, path, { select: () => {
            if (interruptNextRead) {
                interruptNextRead = false;
                // Chrome exposes a generic fetch TypeError to JS for net::ERR_NETWORK_CHANGED.
                return { dispatchThenFail: true };
            }
            return { body: { ok: true, items: [receipt], nextCursor: null } };
        } });
        const demand = { mounted: true, visible: true, focused: true };
        const hook = await renderHook(() => {
            const { controller } = useDeploymentProject(account.accountLifetime, environment.projectSourceId, demand);
            return useDeploymentAttemptHistory(controller, environment.id, demand);
        });
        const latestAttempt = () => hook.getCurrent().snapshot.value?.items[0];
        try {
            await vi.waitFor(() => expect(latestAttempt()?.state).toBe('running'));
            receipt = { ...receipt, state: 'running_unverified', revision: 2, settledAtMs: 2000 };
            interruptNextRead = true;
            const change = buildDeploymentAccountChangeV1({ projectSourceId: environment.projectSourceId,
                environmentId: environment.id, deploymentId: receipt.id, revision: receipt.revision });
            await act(async () => publishHomeAccountChange(serverId, [change.entityId], {
                feedPageConsumed: true, changeKinds: ['account'], entityRevisions: { [change.entityId]: receipt.revision },
            }));
            await vi.waitFor(() => expect(latestAttempt()).toMatchObject({ state: 'running_unverified', revision: 2 }));
            expect(homes.requests.filter(request => request.path.split('?')[0] === path)).toHaveLength(3);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('starts a cold inventory read in the mount commit and preserves the settled inventory across parent renders', async () => {
        const serverId = await homes.addHome({ name: 'Mount cost', serverUrl: 'https://deployment-mount-cost.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const counter = createRenderCommitCounter();
        const commitsAtRead: number[] = [];
        // Count when the real transport starts. Its credential capture awaits before the resulting HTTP request.
        const transportModule = await import('./deploymentReadTransport');
        const createTransport = transportModule.createDeploymentReadTransport;
        const probe = vi.spyOn(transportModule, 'createDeploymentReadTransport').mockImplementation(lifetime => {
            const transport = createTransport(lifetime);
            return { ...transport, listEnvironments: (...args) => {
                commitsAtRead.push(counter.read().commits);
                return transport.listEnvironments(...args);
            } };
        });
        homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useDeploymentInventory(account.accountLifetime, { mounted: true, visible: true, focused: true });
        });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.status).toBe('ready'));
            expect(commitsAtRead).toEqual([1]);
            const result = hook.getCurrent();
            expect(await hook.rerender()).toBe(result);
            expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments')).toHaveLength(1);
        } finally { await hook.unmount(); probe.mockRestore(); account.dispose(); }
    });

    it.each([false, true])('opens one Environment header on a 500-Environment Home (serving Receipt: %s)', async serving => {
        const serverId = await homes.addHome({ name: 'Overview Home', serverUrl: 'https://deploy-overview.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const inventory = Array.from({ length: 500 }, (_, index) => createDeploymentEnvironmentHeaderV1({
            id: `environment-${index}`, contentArtifactId: `environment-artifact-${index}`,
            serverId, owner: { kind: 'account', accountId: 'alice' },
        }));
        const environment = inventory[499]!;
        const receipt = createDeploymentReceiptHeaderV1({ environmentId: environment.id, contentArtifactId: null });
        const content = createDeploymentEnvironmentDetailV1().content;
        const path = `/v1/deployments/environments/${environment.id}`;
        const receiptPath = `/v1/deployments/receipts/${receipt.id}`;
        const demand = { mounted: true, visible: true, focused: true };
        let revision = environment.revision;
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
        homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: inventory, nextCursor: null } });
        homes.answer(serverId, path, { select: () => ({ body: {
            ok: true, environment: { ...environment, revision }, targetLinks: [],
        } }) });
        homes.answer(serverId, `${path}/domains`, { select: () => ({ body: {
            ok: true, environmentId: environment.id, revision, domains: [], nextCursor: null,
        } }) });
        homes.answer(serverId, `${path}/deployments`, { body: { ok: true, items: [], nextCursor: null } });
        homes.answer(serverId, receiptPath, { body: { ok: true, deployment: receipt } });
        const hook = await renderHook(() => {
            const { controller } = useDeploymentProject(account.accountLifetime, environment.projectSourceId, demand);
            return { environment: useDeploymentEnvironment(controller, environment.id, demand),
                domains: useDeploymentEnvironmentDomains(controller, environment.id, demand),
                history: useDeploymentAttemptHistory(controller, environment.id, demand),
                receipt: useDeploymentReceipt(controller, environment.id, serving ? receipt.id : null, demand) };
        });
        const requestsTo = (url: string) => homes.requests.filter(request => request.path.split('?')[0] === url);
        try {
            await vi.waitFor(() => {
                expect(hook.getCurrent().environment.snapshot.value?.environment.id).toBe(environment.id);
                expect(hook.getCurrent().domains.result).toMatchObject({ status: 'empty' });
                expect(hook.getCurrent().history.result).toMatchObject({ status: 'empty' });
                expect(hook.getCurrent().receipt.snapshot.value?.deployment.id).toBe(serving ? receipt.id : undefined);
            });
            expect(requestsTo(path)).toHaveLength(1);
            expect(requestsTo(`${path}/domains`)).toHaveLength(1);
            expect(requestsTo(`${path}/deployments`).map(request => new URLSearchParams(request.path.split('?')[1]).get('attemptsOnly')))
                .toEqual(['true']);
            expect(requestsTo(receiptPath)).toHaveLength(serving ? 1 : 0);
            expect(requestsTo('/v1/deployments/environments')).toHaveLength(0);

            await act(async () => publishHomeAccountChange(serverId, undefined, {
                source: 'connected', changesCatchUp: true,
            }));
            expect(requestsTo(path)).toHaveLength(1);

            revision++;
            const change = buildDeploymentAccountChangeV1({ projectSourceId: environment.projectSourceId,
                environmentId: environment.id, revision });
            await act(async () => publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'] }));
            await vi.waitFor(() => expect(hook.getCurrent().environment.snapshot.value?.environment.revision).toBe(revision));
            expect(requestsTo(path)).toHaveLength(2);
            await act(async () => publishHomeAccountChange(serverId, undefined, { source: 'connected' }));
            await vi.waitFor(() => expect(requestsTo(path)).toHaveLength(3));
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('refreshes only demanded bound Environments on a saved Secret rotation push', async () => {
        const serverId = await homes.addHome({ name: 'Secret revisions', serverUrl: 'https://deployment-secret-revisions.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const base = createDeploymentEnvironmentDetailV1();
        const demand = { mounted: true, visible: true, focused: true };
        const hook = await renderHook(() => useDeploymentProject(account.accountLifetime, base.environment.projectSourceId, demand));
        const controller = hook.getCurrent().controller!;
        const leases: ReturnType<typeof controller.acquireEnvironment>[] = [];
        let savedRevision = 1;
        try {
            for (const id of ['bound', 'other']) {
                const environment = createDeploymentEnvironmentHeaderV1({ id, serverId,
                    contentArtifactId: `artifact-${id}`, owner: { kind: 'account', accountId: 'alice' } });
                const binding = createDeploymentSecretVariableBindingV1({ name: 'TOKEN', phase: 'runtime', resourceId: id, resourceRevision: 1 });
                await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: id },
                    body: JSON.stringify({ ...base.content, bindings: [binding] }) });
                homes.answer(serverId, `/v1/deployments/environments/${id}`, { select: () => ({ body: { ok: true, environment,
                    targetLinks: [createDeploymentTargetLinkHeaderV1({ environmentId: id })],
                    savedSecretRevisions: [{ resourceId: id, revision: savedRevision }] } }) });
                const lease = controller.acquireEnvironment(id, demand);
                leases.push(lease);
                await act(async () => { await lease.refresh(); });
                expect(lease.getSnapshot().status).toBe('ready');
                expect(lease.getSnapshot().value?.secretRevisions[0]?.facts[0]).toMatchObject({
                    currentRevision: 1, runningRevision: null, status: 'unknown' });
            }
            // Creating the second Artifact also pushes the incumbent Account wake;
            // join that admitted refresh before measuring the Secret event alone.
            await act(async () => { await Promise.all(leases.map(lease => lease.refresh())); });
            const reads = (id: string) => homes.requests.filter(request => request.path.split('?')[0] === `/v1/deployments/environments/${id}`);
            const beforeBound = reads('bound').length;
            const beforeOther = reads('other').length;
            savedRevision = 2;
            await act(async () => publishHomeAccountChange(serverId, ['bound'], { changeKinds: ['savedSecretResource'] }));
            await vi.waitFor(() => expect(reads('bound')).toHaveLength(beforeBound + 1));
            await vi.waitFor(() => expect(leases[0]!.getSnapshot().value?.secretRevisions[0]?.facts[0]?.currentRevision).toBe(2));
            expect(reads('other')).toHaveLength(beforeOther);
            expect(leases[1]!.getSnapshot().value?.secretRevisions[0]?.facts[0]?.currentRevision).toBe(1);
        } finally {
            leases.forEach(lease => lease.release());
            await hook.unmount();
            account.dispose();
        }
    });

    it('delivers global activity through a typed Home wake with no content, Machine or unrelated receipt reads', async () => {
        const serverId = await homes.addHome({ name: 'Badge Home', serverUrl: 'https://deployment-badge.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const demand = { mounted: true, visible: true, focused: true };
        let activity = { running: true, failed: false, attentionCount: 2 };
        homes.answer(serverId, '/v1/deployments/environments', { select: () => ({ body: {
            ok: true, items: [], nextCursor: null, activity,
        } }) });
        const hook = await renderHook(() => {
            const controller = useDeploymentAccountController(account.accountLifetime, true, demand);
            return { ...useDeploymentActivity(controller, demand), controller };
        });
        const observed = hook.getCurrent().controller!.acquireActivity(demand);
        const listReads = () => homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
        try {
            await act(async () => { await waitForTestEvent(observed.subscribe, observed.getSnapshot, snapshot => snapshot.status === 'ready'); });
            expect(hook.getCurrent().snapshot.value).toEqual(activity);
            expect(listReads()).toHaveLength(1);
            expect(new URLSearchParams(listReads()[0]!.path.split('?')[1]).get('projection')).toBe('activity');
            await act(async () => {
                publishHomeAccountChange(serverId, Array.from({ length: 100 }, (_, index) => buildDeploymentAccountChangeV1({
                    projectSourceId: 'source', environmentId: `environment-${index}`, deploymentId: `receipt-${index}`, revision: 2,
                }).entityId), { changeKinds: ['account'] });
            });
            expect(listReads()).toHaveLength(1);
            activity = { running: false, failed: true, attentionCount: 3 };
            await act(async () => {
                publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({ projectSourceId: 'source',
                    environmentId: 'changed-environment', revision: 3, activityChanged: true }).entityId], { changeKinds: ['account'] });
                await waitForTestEvent(observed.subscribe, observed.getSnapshot, snapshot => snapshot.value?.failed === true);
            });
            expect(hook.getCurrent().snapshot.value).toEqual(activity);
            expect(listReads()).toHaveLength(2);
            expect(homes.requests.filter(request => request.path.startsWith('/v1/artifacts') || request.path === '/v1/machines')).toEqual([]);
        } finally { observed.release(); await hook.unmount(); account.dispose(); }
    });

    it.each([false, true])('opens one Account inventory page with partial coverage and continuation (Services: %s)', async services => {
        const serverId = await homes.addHome({ name: 'App inventory', serverUrl: 'https://app-inventory.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        const runtime = createDeploymentTargetLinkHeaderV1();
        const archived = createDeploymentEnvironmentHeaderV1({ id: 'removed-env', serverId, projectSourceId: 'removed-project',
            deletedAtMs: 1000, contentArtifactId: 'removed-artifact', owner: { kind: 'account', accountId: 'alice' } });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App inventory' }, body: '{}' });
        let sourceName = 'Saved Source on another device';
        homes.answer(serverId, '/v1/deployments/environments', { select: (_body, request) => {
            const withArchived = new URL(request.url).searchParams.get('includeDeleted') === 'true';
            return { body: { ok: true, items: withArchived ? [environment, archived] : [environment],
                projectSources: [{ id: environment.projectSourceId, name: sourceName },
                    ...(withArchived ? [{ id: archived.projectSourceId, name: 'Archived Source' }] : [])],
                runtimeTargetLinks: [runtime], coverage: 'partial', nextCursor: 'native-next-page' } };
        } });
        const demand = { mounted: true, visible: true, focused: true };
        const useInventory = services ? useServicesDeploymentInventory : useDeploymentInventory;
        let hook = await renderHook(() => useInventory(account.accountLifetime, demand));
        try {
            const controller = hook.getCurrent().controller;
            expect(controller).not.toBeNull();
            expect(controller!.scope.projectSourceId).toBeUndefined();
            const observed = controller!.acquireCollection({}, demand);
            try {
                await act(async () => { await waitForTestEvent(observed.subscribe, observed.getSnapshot, snapshot => snapshot.status === 'ready'); });
            } finally { observed.release(); }
            expect(hook.getCurrent().snapshot).toMatchObject({ status: 'ready', value: {
                items: [{ environment, title: 'App inventory', projectSourceName: sourceName, runtimeTargetLink: runtime }],
                coverage: 'partial', hasNextPage: true, hasPreviousPage: false,
            } });
            const reads = homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
            expect(reads).toHaveLength(1);
            expect(reads[0]!.path).not.toContain('projectSourceId');
            await hook.unmount();
            hook = await renderHook(() => useInventory(account.accountLifetime, demand));
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.status).toBe('ready'));
            expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments'),
                'current Environment headers survive remount without another read').toHaveLength(1);
            sourceName = 'Renamed at the Source owner';
            await act(async () => publishHomeAccountChange(serverId, ['projects:sources'], { changeKinds: ['account'] }));
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.value?.items[0]?.projectSourceName).toBe(sourceName));
            expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments')).toHaveLength(2);
            expect(homes.requests.filter(request => request.path.startsWith('/v1/projects/sources'))).toEqual([]);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('does no Services inventory reads for deploy updates behind the modal and reads the settled row on return', async () => {
        const serverId = await homes.addHome({ name: 'Covered Services', serverUrl: 'https://covered-services.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        let receipt = createDeploymentReceiptHeaderV1({ environmentId: environment.id, state: 'running',
            settledAtMs: undefined, contentArtifactId: null });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App' },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1().content) });
        const collectionPath = '/v1/deployments/environments';
        homes.answer(serverId, collectionPath, { select: () => ({ body: {
            ok: true, items: [environment], currentDeployments: [receipt], nextCursor: null,
        } }) });
        const counter = createRenderCommitCounter();
        let visibleModal: string | null = null;
        const wrapper = ({ children }: React.PropsWithChildren) =>
            React.createElement(VisibleModalIdContext.Provider, { value: visibleModal }, children);
        const hook = await renderHook(() => {
            useRenderCommitCounter(counter);
            return useServicesDeploymentInventory(account.accountLifetime, { mounted: true, visible: true, focused: true });
        }, { wrapper });
        const requests = () => homes.requests.filter(({ path }) => path.split('?')[0] === collectionPath).length;
        const current = () => hook.getCurrent().snapshot.value?.items[0]?.currentDeployment;
        try {
            await vi.waitFor(() => expect(current()?.state).toBe('running'));
            expect(requests()).toBe(1);
            visibleModal = 'deploy-an-app';
            await hook.rerender();
            const beforeProgress = counter.read().commits;
            for (let step = 0; step < 5; step++) {
                receipt = { ...receipt, revision: receipt.revision + 1,
                    ...(step === 4 ? { state: 'succeeded', settledAtMs: 2000 } : {}) };
                const change = buildDeploymentAccountChangeV1({ projectSourceId: environment.projectSourceId,
                    environmentId: environment.id, deploymentId: receipt.id, revision: receipt.revision });
                await act(async () => publishHomeAccountChange(serverId, [change.entityId], { changeKinds: ['account'] }));
            }
            expect(requests()).toBe(1);
            expect(counter.read().commits).toBe(beforeProgress);
            visibleModal = null;
            await hook.rerender();
            await vi.waitFor(() => expect(current()?.state).toBe('succeeded'));
            expect(requests()).toBe(2);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it('updates the visible Apps rail from the open Source receipt without rereading the Account collection on progress', async () => {
        const serverId = await homes.addHome({ name: 'Deploy progress', serverUrl: 'https://deploy-progress.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        let receipt = createDeploymentReceiptHeaderV1({ environmentId: environment.id, state: 'running', settledAtMs: undefined });
        const { content } = createDeploymentReceiptDetailV1();
        const step = (id: string, label: string) => ({ id, label, state: 'running' as const });
        const build = step('build', 'Build');
        const start = step('start', 'Start');
        const document = (stage: typeof build) => ({
            artifactId: receipt.contentArtifactId!,
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deploy', steps: [stage] },
            body: JSON.stringify({ ...content, steps: [stage] }),
        });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App' },
            body: JSON.stringify(createDeploymentEnvironmentDetailV1().content) });
        const created = await account.createArtifactDocument(document(build));
        const collectionPath = '/v1/deployments/environments';
        const receiptPath = `/v1/deployments/receipts/${receipt.id}`;
        let receiptReadMissing = false;
        homes.answer(serverId, collectionPath, { select: () => ({ body: {
            ok: true, items: [environment], currentDeployments: [receipt], nextCursor: null,
        } }) });
        homes.answer(serverId, receiptPath, { select: () => ({ body: receiptReadMissing
            ? { ok: false, error: 'not_found' } : { ok: true, deployment: receipt } }) });
        const demand = { mounted: true, visible: true, focused: true };
        const previousScope = storage.getState().profileScope;
        const previousHome = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        publishAppliedActiveServerSnapshot({ serverId, serverUrl: 'https://deploy-progress.test', generation: previousHome.generation + 1 });
        storage.setState({ profileScope: { serverId, accountId: 'alice' } });
        const hook = await renderHook(() => {
            const rail = useServicesDeploymentInventory(useActiveDeploymentAccountLifetime(), demand);
            const { controller } = useDeploymentProjectRoute(serverId, environment.projectSourceId, demand);
            return { rail, receipt: useDeploymentReceipt(controller, environment.id, receipt.id, demand) };
        });
        const requestsTo = (path: string) => homes.requests.filter(request => request.path.split('?')[0] === path).length;
        const publish = () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
            projectSourceId: environment.projectSourceId, environmentId: environment.id, deploymentId: receipt.id, revision: receipt.revision,
        }).entityId], { changeKinds: ['account'] });
        const currentRailReceipt = () => hook.getCurrent().rail.snapshot.value?.items[0]?.currentDeployment;
        try {
            await vi.waitFor(() => {
                expect(currentRailReceipt()?.steps).toEqual([build]);
                expect(hook.getCurrent().receipt.snapshot.value?.deployment.revision).toBe(1);
            });
            expect(requestsTo(collectionPath)).toBe(1);
            expect(requestsTo(receiptPath)).toBe(1);

            const updated = await account.updateArtifactDocument({ ...document(start), expectedRevision: created.revision });
            if (!updated.ok) throw new Error('Expected the staged receipt update to succeed');
            receipt = { ...receipt, revision: 2, contentHeaderVersion: updated.revision.headerVersion,
                contentBodyVersion: updated.revision.bodyVersion };
            await act(async () => publish());
            await vi.waitFor(() => expect(currentRailReceipt()?.steps).toEqual([start]));
            expect(requestsTo(receiptPath)).toBe(2);
            expect(requestsTo(collectionPath)).toBe(1);

            receiptReadMissing = true;
            receipt = { ...receipt, revision: 3 };
            await act(async () => publish());
            await vi.waitFor(() => expect(currentRailReceipt()?.revision).toBe(3));
            expect(currentRailReceipt()?.steps).toEqual([start]);
            expect(requestsTo(receiptPath)).toBe(3);
            expect(requestsTo(collectionPath)).toBe(2);

            receiptReadMissing = false;
            receipt = { ...receipt, revision: 4, state: 'succeeded', settledAtMs: 2000 };
            await act(async () => publish());
            await vi.waitFor(() => expect(currentRailReceipt()?.state).toBe('succeeded'));
            expect(requestsTo(receiptPath)).toBe(4);
            expect(requestsTo(collectionPath)).toBe(3);

            await act(async () => storage.setState({ profileScope: { serverId, accountId: 'other-account' } }));
            expect(hook.getCurrent().rail.snapshot.value).toBeNull();
            expect(requestsTo(collectionPath)).toBe(3);
        } finally {
            await hook.unmount();
            storage.setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousHome, previousAvailability);
            account.dispose();
        }
    });

    it('adds a newly created Environment to a mounted empty Account-wide hub on its typed publication', async () => {
        const serverId = await homes.addHome({ name: 'New Environment', serverUrl: 'https://new-environment.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Production' }, body: '{}' });
        let created = false;
        homes.answer(serverId, '/v1/deployments/environments', { select: () => ({ body: {
            ok: true, items: created ? [environment] : [], nextCursor: null,
        } }) });
        const demand = { mounted: true, visible: true, focused: true };
        const hook = await renderHook(() => useDeploymentInventory(account.accountLifetime, demand));
        const listReads = () => homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
        try {
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.status).toBe('ready'));
            expect(hook.getCurrent().snapshot.value?.items).toEqual([]);
            expect(listReads()).toHaveLength(1);
            created = true;
            await act(async () => publishHomeAccountChange(serverId, [buildDeploymentAccountChangeV1({
                projectSourceId: environment.projectSourceId, environmentId: environment.id, revision: environment.revision,
            }).entityId], { changeKinds: ['account'] }));
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.value?.items[0]?.environment.id).toBe(environment.id));
            expect(listReads()).toHaveLength(2);
        } finally { await hook.unmount(); account.dispose(); }
    });

    it.each(['socket', 'feed-page'] as const)('refreshes demanded Environments on a linked-identity change (%s)', async (source) => {
        const serverId = await homes.addHome({ name: 'Deployment Identity', serverUrl: 'https://deployment-identity.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const first = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        await account.createArtifactDocument({ artifactId: first.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: '{}' });
        homes.answer(serverId, '/v1/deployments/environments', { select: () => ({ body: { ok: true, items: [first], nextCursor: null } }) });
        const hook = await renderHook(() => {
            const project = useDeploymentProject(account.accountLifetime, first.projectSourceId, { mounted: true, visible: true, focused: true });
            return { project, rows: useDeploymentCollection(project.controller, { mounted: true, visible: true, focused: true }) };
        });
        const environmentReads = () => homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
        try {
            await vi.waitFor(() => expect(hook.getCurrent().rows.snapshot.status).toBe('ready'));
            expect(environmentReads()).toHaveLength(1);
            // Restricted-Team Environment access follows the Account's linked identities.
            await act(async () => { void ((source === 'socket'
                ? publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'],
                    entityIds: [ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1] }, 'socket')
                // The focused Home's applied feed page publishes its exact changed ids.
                : publishHomeAccountChange(serverId, [ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1],
                    { feedPageConsumed: true, changeKinds: ['account'] }))); });
            await vi.waitFor(() => expect(environmentReads()).toHaveLength(2));
        } finally {
            await hook.unmount();
            account.dispose();
        }
    });

    it('shares the demanded read owner, accepts exact Home push, and withdraws it on real Account replacement', async () => {
        const serverUrl = 'https://deployment-project.test';
        const serverId = await homes.addHome({ name: 'Deployment Project', serverUrl, accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const first = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
        await account.createArtifactDocument({ artifactId: first.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: '{}' });
        let row = first;
        homes.answer(serverId, '/v1/deployments/environments', { select: () => ({ body: { ok: true, items: [row], nextCursor: null } }) });
        const hook = await renderHook(() => {
            const left = useDeploymentProject(account.accountLifetime, first.projectSourceId, { mounted: true, visible: true, focused: true });
            const right = useDeploymentProject(account.accountLifetime, first.projectSourceId, { mounted: true, visible: true, focused: true });
            return { left, right,
                leftRows: useDeploymentCollection(left.controller, { mounted: true, visible: true, focused: true }),
                rightRows: useDeploymentCollection(right.controller, { mounted: true, visible: true, focused: true }),
            };
        });
        const environmentReads = () => homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
        try {
            expect(hook.getCurrent().left.controller).not.toBeNull();
            expect(hook.getCurrent().left.controller).toBe(hook.getCurrent().right.controller);
            const initial = hook.getCurrent().left.controller!.acquireCollection({}, { mounted: true, visible: true, focused: true });
            try {
                await act(async () => { await waitForTestEvent(initial.subscribe, initial.getSnapshot, snapshot => snapshot.status === 'ready'); });
            } finally { initial.release(); }
            expect(hook.getCurrent().leftRows.snapshot).toMatchObject({ status: 'ready', failure: null });
            expect(hook.getCurrent().leftRows.snapshot.value?.items).toEqual([{ environment: first, title: 'Staging',
                projectSourceName: null, liveVersionTitle: null, currentDeployment: null, chip: null }]);
            expect(environmentReads()).toHaveLength(1);
            const stable = hook.getCurrent().leftRows.snapshot;
            await act(async () => publishHomeAccountChange(serverId, ['unrelated-subject'], { changeKinds: ['account'] }));
            expect(hook.getCurrent().leftRows.snapshot).toBe(stable);
            expect(environmentReads()).toHaveLength(1);
            const unrelated = buildDeploymentAccountChangeV1({ projectSourceId: 'another-source', environmentId: 'another-environment', revision: 2 });
            await act(async () => publishHomeAccountChange(serverId, [unrelated.entityId], { changeKinds: ['account'] }));
            expect(environmentReads()).toHaveLength(1);
            row = createDeploymentEnvironmentHeaderV1({ ...first, revision: 2 });
            const change = buildDeploymentAccountChangeV1({ projectSourceId: first.projectSourceId, environmentId: first.id, revision: 2 });
            const settlement = buildDeploymentAccountChangeV1({ projectSourceId: first.projectSourceId, environmentId: first.id, deploymentId: 'settled-receipt', revision: 2 });
            expect(readDeploymentAccountChangeV1({ kind: change.kind, entityId: change.entityId })).toEqual({
                projectSourceId: first.projectSourceId, environmentId: first.id,
            });
            expect(readDeploymentAccountChangeV1({ ...change, hint: unrelated.hint })).toBeNull();
            expect(readDeploymentAccountChangeV1({ kind: 'account', entityId: `deployment-environment:${encodeURIComponent(first.id)}` }))
                .toEqual({ environmentId: first.id });
            const observed = hook.getCurrent().left.controller!.acquireCollection({}, { mounted: true, visible: true, focused: true });
            try {
                const changed = waitForTestEvent(observed.subscribe, observed.getSnapshot,
                    snapshot => snapshot.value?.items[0]?.environment.revision === 2);
                await act(async () => {
                    publishHomeAccountChange(serverId, [change.entityId, settlement.entityId], { changeKinds: ['account'] });
                    await changed;
                });
            } finally { observed.release(); }
            expect(hook.getCurrent().leftRows.snapshot.value?.items[0]?.environment.revision).toBe(2);
            expect(environmentReads()).toHaveLength(2);
            expect(hook.getCurrent().rightRows.snapshot.value).toBe(hook.getCurrent().leftRows.snapshot.value);
            const token = `e30.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature`;
            await act(async () => { await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId }, { token }); });
            expect(hook.getCurrent().leftRows.snapshot.value).toBeNull();
        } finally {
            await hook.unmount();
            account.dispose();
        }
    });

    it('reuses a project controller environment entry in useEnvironmentRecord with 0 duplicate environments.get calls', async () => {
        const serverId = await homes.addHome({ name: 'Shared env record', serverUrl: 'https://shared-env-record.test', accountId: 'alice' });
        const account = await captureLazyActionAccountContext(serverId);
        const detail = createDeploymentEnvironmentDetailV1({
            environment: createDeploymentEnvironmentHeaderV1({ serverId, projectSourceId: 'source-shared', owner: { kind: 'account', accountId: 'alice' } }),
        });
        await account.createArtifactDocument({
            artifactId: detail.environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
            body: JSON.stringify(detail.content),
        });
        const environmentPath = `/v1/deployments/environments/${detail.environment.id}`;
        homes.answer(serverId, environmentPath, { body: { ok: true, environment: detail.environment, targetLinks: [] } });
        const demand = { mounted: true, visible: true, focused: true };
        const projectHook = await renderHook(() => {
            const { controller } = useDeploymentProjectRoute(serverId, detail.environment.projectSourceId, demand);
            return useDeploymentEnvironment(controller, detail.environment.id, demand);
        });
        const envGetCount = () => homes.requests.filter(request => request.path.split('?')[0] === environmentPath).length;
        let recordHook: Awaited<ReturnType<typeof renderHook>> | null = null;
        try {
            await vi.waitFor(() => expect(projectHook.getCurrent().snapshot.status).toBe('ready'));
            expect(envGetCount()).toBe(1);
            recordHook = await renderHook(() => useEnvironmentRecord(serverId, detail.environment.id));
            await vi.waitFor(() => expect(recordHook!.getCurrent()).toMatchObject({
                settled: true,
                value: { content: { name: detail.content.name } },
            }));
            expect(envGetCount()).toBe(1);
        } finally {
            await recordHook?.unmount();
            await projectHook.unmount();
            account.dispose();
        }
    });
});

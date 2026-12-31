import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { installHostResourceWatchSocket } from './resourceWatchSocket.testFixture';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ExternalActionRequestEnvelopeV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { DeploymentEnvironmentHealthAggregateV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance, type HomeDomainAnswer } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getStorage } from '@/sync/domains/state/storage';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { publishMachineContributionRegistryProjectionInvalidation } from '@/sync/ops/machineContributionRegistryProjectionRevision';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { clearMachineRequestReachabilityForMachine } from '@/sync/domains/machines/reachability/machineReachability';
import * as machineServiceResource from '@/components/machines/resources/useMachineServiceResource';
import { machineServicesListProjection } from '@/components/machines/services/machineServicesListProjection';
import { createDeploymentReadTransport } from './deploymentReadTransport';
import { observeDeploymentSavedChecks } from './observeDeploymentSavedChecks';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import type { DeploymentDomainReadItemV1 } from '@happier-dev/deployments';

import { deploymentServingOutage } from './deploymentPresentation';
import { domainHealthObserver } from './observeEnvironmentHealth';

it('publishes the metadata read refusal to the domain health row', async () => {
    const domain = DeploymentDomainHeaderV1Schema.parse({
        v: 1, id: 'domain', environmentId: 'environment', targetLinkId: 'target', revision: 1,
        state: 'active', contentArtifactId: 'domain-content', contentHeaderVersion: 1,
        contentBodyVersion: 1, createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1,
    });
    const lifetime = { scope: { serverId, accountId: 'account' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const unavailable = Object.assign(new Error('Machine unavailable'), { code: 'machine_unavailable' });
    const publish = vi.fn();
    const content = { v: 1 as const, hostname: 'app.example.test', target: { kind: 'native' as const, service: 'web', containerPort: 3000 } };
    const close = domainHealthObserver(lifetime, async () => { throw unavailable; })(
        lifetime.scope, 'environment', [{ domain, title: 'Application', content }], publish, { signal: new AbortController().signal },
    );
    try {
        await vi.waitFor(() => expect(publish).toHaveBeenCalledWith([{ domain, title: 'Application', content, healthUnavailableReason: 'machine_unavailable' }]));
    } finally { close(); }
});

// Replace only Home HTTP/credentials; keep Action admission, Resource and P40 real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await import('@/sync/ops/actions/defaultActionExecutor');
let serverId: string;
beforeEach(async () => {
    await homes.reset();
    serverId = await homes.addHome({ name: 'Current edge', serverUrl: 'https://current-edge.test',
        serverIdentityId: 'srv_current_edge', accountId: 'account', currentAccount: true, active: false });
});
afterEach(async () => { await homes.reset(); });

it('retains the Home refusal when a member opens Environment saved checks', async () => {
    const environmentId = 'private-check-environment';
    const path = '/v3/automations/query';
    await homes.switchAccount(serverId, 'member', { currentAccount: true });
    homes.answer(serverId, `POST ${path}`, { status: 403, body: { error: 'source_access_denied' } });
    const lifetime = { scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'member' },
        isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const publish = vi.fn();
    const observer = observeDeploymentSavedChecks(lifetime, environmentId, publish, { definitions: false, shared: true });
    try {
        await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ pending: false })));
        expect(homes.requestsFor(path).map(({ serverId, method, input }) => ({ serverId, method, input }))).toEqual([
            { serverId, method: 'POST', input: { savedHealthWatchers: { serverId: 'srv_current_edge', environmentId } } },
        ]);
        expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
            shared: { kind: 'failed', code: 'source_access_denied', retryable: false },
        }));
    } finally { observer.dispose(); }
});

it('retains a shared read during refresh and consumes a notice that arrives in flight', async () => {
    const path = '/v3/automations/query';
    let resolveRefresh!: () => void;
    const refreshing = new Promise<void>(resolve => { resolveRefresh = resolve; });
    homes.answer(serverId, `POST ${path}`, { select: () => ({
        ...(homes.requestsFor(path).length === 2 ? { respondAfter: refreshing } : {}),
        body: { savedHealthWatchers: [], nextCursor: null },
    }) });
    const lifetime = { scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: 'account' },
        isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const publish = vi.fn();
    const observer = observeDeploymentSavedChecks(lifetime, null, publish, { definitions: false, shared: true });
    const wake = () => publishHomeAccountChange(lifetime.scope.serverId, undefined, { source: 'snapshot' });
    const ready = { kind: 'ready', value: { items: [], unavailable: [] } };
    try {
        await waitForHomeGovernance(() => {
            expect(homes.requestsFor(path)).toHaveLength(1);
            expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ pending: false }));
        });
        expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ pending: false, shared: ready }));
        wake();
        await waitForHomeGovernance(() => expect(homes.requestsFor(path)).toHaveLength(2));
        wake();
        expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ pending: true, shared: ready }));
        resolveRefresh();
        await waitForHomeGovernance(() => {
            expect(homes.requestsFor(path)).toHaveLength(3);
            expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ pending: false, shared: ready }));
        });
        expect(homes.requestsFor(path).map(({ input }) => input)).toEqual(
            Array.from({ length: 3 }, () => ({ savedHealthWatchers: { serverId: 'srv_current_edge' } })),
        );
    } finally {
        resolveRefresh();
        observer.dispose();
    }
});

it('keeps an open Environment saved-check definition list idle until Home publishes a change', async () => {
    const environmentId = 'saved-check-environment';
    const definitionsPath = '/v3/automations/query?hostedWorkflowSite=1';
    const lifetime = { scope: { serverId, accountId: 'account' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const publish = vi.fn();
    vi.useFakeTimers();
    const observer = observeDeploymentSavedChecks(lifetime, environmentId, publish, { definitions: true });
    try {
        await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({
            pending: false, definitions: { status: 'ready', sources: [], homeChecks: [] },
        })));
        expect(homes.requestsFor(definitionsPath)).toHaveLength(1);
        expect(homes.requestsFor(definitionsPath)[0]?.input).toMatchObject({ healthCheckSources: { environmentId } });

        const idleStart = homes.requests.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(homes.requests.slice(idleStart)).toEqual([]);

        publishHomeAccountChange(serverId);
        await vi.waitFor(() => expect(homes.requestsFor(definitionsPath)).toHaveLength(2));
    } finally {
        observer.dispose();
        vi.useRealTimers();
    }
});

it.each([
    { refusal: 'target_unavailable', recovery: 'registry' },
    { refusal: 'target_unavailable', recovery: 'reconnect' },
    { refusal: 'credential_scope_denied', recovery: 'none' },
    { refusal: 'none', recovery: 'steady-detail' },
] as const)(
    'settles Machine Services $refusal with zero idle requests and recovery via $recovery', async ({ refusal, recovery }) => {
    const machineId = `machine-${recovery}`;
    const installationId = 'installation';
    const row = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'account' }), installationId };
    const offlineId = `offline-${recovery}`;
    const idleId = `unserved-${recovery}`;
    const distinctMachines = [machineId, offlineId, idleId].map(id => createHydratedPlainMachineFixture({
        id, accountId: 'account', machine: { installationId, active: id !== offlineId, activeAt: Date.now(), presenceProtocolVersion: 1 },
    }));
    getStorage().getState().applyMachines(distinctMachines, false, { sourceServerId: serverId, sourceAccountId: 'account',
        activityUpdates: distinctMachines.map(({ id, active, activeAt }) => ({ id, active, activeAt })) });
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => ({ ...row, id, active: id !== offlineId })).json(),
    }) });
    const actionId = 'machines.services.list';
    const path = `/v1/actions/${actionId}`;
    const admissions: { machineId: string; method: string | undefined }[] = [];
    homes.answer(serverId, `${path}/execution-authorization`, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        if (envelope.target?.kind !== 'machine') throw new Error('Expected a Machine Services target');
        const targetId = envelope.target.machineId;
        admissions.push({ machineId: targetId, method: envelope.resourceContinuation?.method });
        return { body: { v: 1, token: 'machine-services-proof', binding: {
            serverIdentityId: 'srv_current_edge', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
            actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: targetId }, machineId: targetId, installationId,
            custodianAccountId: 'account', accountEncryptionMode: 'plain',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
    } });
    const bytes = Buffer.from(JSON.stringify({ kind: 'snapshot', services: [] }));
    const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
    const requests: string[] = [];
    let liveWatches = 0;
    let pushes = 0;
    let change: (() => void) | undefined;
    let refused = true;
    let refuseParkedWatch: (() => void) | undefined;
    const read = RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ;
    const open = RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_WATCH_OPEN;
    homes.answer(serverId, path, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        const continuation = envelope.resourceContinuation;
        if (continuation?.method !== read) throw new Error('Idle watches must never send another Action HTTP request');
        requests.push(continuation.method);
        const reply: HomeDomainAnswer = { body: { v: 1, actionId, requestId: envelope.requestId,
            execution: { ok: true, result: { ok: true, resource: continuation.params.resource,
                contentType: 'application/json', bytesBase64: bytes.toString('base64'), digest } } } };
        return reply;
    } });
    const socket = installHostResourceWatchSocket({ actionId, digest: () => digest, onOpen(watch) {
        requests.push(open);
        liveWatches++;
        refuseParkedWatch = () => watch.refuse(refusal);
        change = () => {
            pushes++;
            watch.invalidate(`sha256:${'a'.repeat(64)}`);
        };
        if (refusal === 'target_unavailable' && refused) queueMicrotask(() => watch.refuse(refusal));
    }, onDisconnect() { liveWatches--; } });
    const scope = { serverId, accountId: 'account' };
    const lifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const transport = createDeploymentReadTransport(lifetime);
    const resource = machineServiceResource.createMachineServiceResourceBinding({ accountLifetime: lifetime, reference: {
        hostRead: actionId, input: { serverId, machineId },
    }, projection: machineServicesListProjection });
    const rows = [...Array.from({ length: 500 }, (_, index) => ({ id: `apps-${index}`, target: machineId })),
        { id: 'offline-app', target: offlineId }, { id: 'unserved-app', target: idleId }].map(({ id, target }) => {
        const link = createDeploymentTargetLinkHeaderV1({ environmentId: id, machines: [target],
            activeDeploymentId: target === idleId ? undefined : `serving-${id}`,
            members: [{ machineId: target, installationId, state: 'active' }] });
        return { title: id, environment: createDeploymentEnvironmentHeaderV1({ serverId, id, runtimeTargetLinkId: link.id }),
            runtimeTargetLink: link };
    });
    const abort = new AbortController();
    const createBinding = machineServiceResource.createMachineServiceResourceBinding;
    const attachments: string[] = [];
    // Count local attachments at the Resource boundary while keeping the real selection and transport.
    const measureBinding: typeof createBinding = input => {
        const binding = createBinding(input);
        if (input.reference.hostRead === 'machines.services.list') {
            const subscribe = binding.selection.subscribe;
            const machineId = 'machineId' in input.reference.input ? input.reference.input.machineId : null;
            return {
                ...binding,
                selection: {
                    ...binding.selection,
                    subscribe: (listener, live) => {
                        if (machineId) attachments.push(machineId);
                        return subscribe(listener, live);
                    },
                },
            };
        }
        return binding;
    };
    const measureBindings = vi.spyOn(machineServiceResource, 'createMachineServiceResourceBinding')
        .mockImplementation(measureBinding);
    vi.useFakeTimers();
    const anyDescriptor = Object.getOwnPropertyDescriptor(AbortSignal, 'any');
    if (recovery === 'steady-detail') Object.defineProperty(AbortSignal, 'any', { configurable: true, value: undefined });
    const publishDetail = vi.fn();
    const publishCollection = vi.fn();
    const firstRow = rows[0]!;
    let currentDetail = createDeploymentEnvironmentDetailV1({ environment: firstRow.environment,
        targetLinks: [{ targetLink: firstRow.runtimeTargetLink }] });
    const controller = createDeploymentReadControllerV1({ scope, transport: { ...transport,
        readEnvironment: async () => ({ ok: true, value: currentDetail }),
    } });
    const detailLease = recovery === 'steady-detail'
        ? controller.acquireEnvironment(firstRow.environment.id, { mounted: true, visible: true, focused: true }, { health: true })
        : null;
    const stop = detailLease ? detailLease.subscribe(publishDetail)
        : transport.observeEnvironmentCollectionHealth!(scope, rows, publishCollection, { signal: abort.signal });
    try {
        await vi.waitFor(() => expect(requests).toContain(open));
        expect(admissions.filter(admission => admission.method === read).map(admission => admission.machineId)).toEqual([machineId]);
        expect(new Set(admissions.map(admission => admission.machineId))).toEqual(new Set([machineId]));
        expect(attachments).toEqual([machineId]);
        expect(requests.filter(method => method === read)).toHaveLength(1);
        expect(requests.filter(method => method === open)).toHaveLength(1);
        if (refusal === 'credential_scope_denied') {
            await vi.waitFor(() => expect(resource.selection.getSnapshot()).toMatchObject({
                subscription: 'live', value: { kind: 'snapshot', services: [] },
            }));
            refuseParkedWatch?.();
        }
        const openCount = requests.length;
        if (detailLease) {
            await vi.waitFor(() => expect(detailLease.getSnapshot().value?.healthFeed?.status).toBe('ready'));
            const protection = currentDetail.environment.protection === 'production' ? 'nonProduction' : 'production';
            currentDetail = { ...currentDetail, environment: { ...currentDetail.environment, protection,
                revision: currentDetail.environment.revision + 1 } };
            await detailLease.refresh();
            expect(detailLease.getSnapshot().value?.environment.protection).toBe(protection);
            await vi.waitFor(() => expect(detailLease.getSnapshot().value?.healthFeed?.status).toBe('ready'));
            expect(requests.filter(method => method === open)).toHaveLength(1);
            expect(requests.filter(method => method === read)).toHaveLength(1);
            const published = publishDetail.mock.calls.length;
            const authorized = admissions.length;
            const homeRequests = homes.requestsFor('/v1/machines/read-batch').length;
            publishMachineContributionRegistryProjectionInvalidation({ serverId, machineId: 'unrelated-machine' }, 'authority');
            await vi.advanceTimersByTimeAsync(60_000);
            expect({ homeRequests: homes.requestsFor('/v1/machines/read-batch').length - homeRequests,
                authorizations: admissions.length - authorized, actions: requests.length - openCount,
                publishes: publishDetail.mock.calls.length - published }).toEqual({
                homeRequests: 0, authorizations: 0, actions: 0, publishes: 0,
            });
            expect(liveWatches).toBe(1);
            change?.();
            await vi.waitFor(() => expect(requests.filter(method => method === read)).toHaveLength(2));
            expect(pushes).toBe(1);
            expect(admissions.filter(entry => entry.method === open)).toHaveLength(1);
            return;
        }
        await vi.advanceTimersByTimeAsync(60_000);
        expect(requests.slice(openCount)).toEqual([]);
        if (recovery === 'registry') {
            const offline = [...publishCollection.mock.calls].reverse().find(([id]) => id === 'offline-app')?.[1];
            expect(offline).toMatchObject({
                status: 'unknown',
                members: [{ evidence: [{ source: 'presence', reason: 'machine_offline' }] }],
            });
        }
        if (refusal === 'credential_scope_denied') {
            expect(resource.selection.getSnapshot()).toMatchObject({
                pending: 'idle', subscription: 'ended', error: { code: 'denied', diagnostics: [refusal] },
            });
            expect(resource.selection.getSnapshot().value).toBeUndefined();
            return;
        }
        expect(resource.selection.getSnapshot()).toMatchObject({
            pending: 'idle', subscription: 'reconnecting', error: { code: 'target_unavailable' },
        });
        refused = false;
        const recover = (id: string) => recovery === 'reconnect'
            ? clearMachineRequestReachabilityForMachine(scope, id)
            : publishMachineContributionRegistryProjectionInvalidation({ serverId, machineId: id }, 'authority');
        recover('unrelated-machine');
        await vi.advanceTimersByTimeAsync(0);
        expect(requests).toHaveLength(openCount);
        recover(machineId);
        await vi.waitFor(() => expect(requests.filter(method => method === open)).toHaveLength(2));
        await vi.waitFor(() => expect(resource.selection.getSnapshot()).toMatchObject({
            pending: 'idle', subscription: 'live', freshness: 'fresh', value: { kind: 'snapshot', services: [] },
        }));
        expect(requests.filter(method => method === read)).toHaveLength(2);
        if (recovery === 'registry') {
            getStorage().getState().applyMachineActivityUpdates([{ id: offlineId, active: true, activeAt: Date.now() }],
                { sourceServerId: serverId, sourceAccountId: 'account' });
            await vi.waitFor(() => expect(admissions.filter(admission => admission.machineId === offlineId && admission.method === read))
                .toHaveLength(1));
            expect(admissions.some(admission => admission.machineId === idleId)).toBe(false);
        }
    } finally {
        abort.abort();
        stop();
        detailLease?.release();
        controller.retire();
        measureBindings.mockRestore();
        socket.mockRestore();
        if (recovery === 'steady-detail') {
            if (anyDescriptor) Object.defineProperty(AbortSignal, 'any', anyDescriptor);
            else Reflect.deleteProperty(AbortSignal, 'any');
        }
        vi.useRealTimers();
    }
});

it.each([true, false])('keeps selected Domain facts on unavailability, with active Environment detail: %s', async reuseDetail => {
    const base = createDeploymentEnvironmentDetailV1();
    const link = createDeploymentTargetLinkHeaderV1();
    const environment = { ...base.environment, serverId, controllerMachineId: 'controller', runtimeTargetLinkId: link.id };
    const environmentPath = `/v1/deployments/environments/${environment.id}`;
    homes.answer(serverId, environmentPath, { body: { ok: true, environment, targetLinks: [link] } });
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'selected-domain', environmentId: environment.id,
        targetLinkId: link.id, revision: 1, state: 'active', contentArtifactId: 'domain-content', contentHeaderVersion: 1,
        contentBodyVersion: 1, createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1 });
    const item: DeploymentDomainReadItemV1 = { domain, title: 'Application', content: {
        hostname: 'app.test', target: { service: 'web', containerPort: 80 } } };
    const facts = { availability: 'observed', unavailableReason: null, observedAt: 1000, vantage: 'outside',
        certificate: { state: 'expiresSoon', expiresAt: 3000 },
        needsYou: { cause: 'certificate', reason: 'expiresSoon', vantage: 'outside' } } as const;
    const input = { serverId: 'srv_current_edge', machineId: 'controller', environmentId: environment.id, targetLinkId: link.id, domainIds: [domain.id] };
    const reference = { hostRead: 'deployments.health.edge', input };
    let mismatch: 'environment' | 'link' | 'revision' | undefined;
    const content = () => {
        const bytes = Buffer.from(JSON.stringify({ ok: true, environmentId: mismatch === 'environment' ? 'other-environment' : environment.id,
            targetLinkId: mismatch === 'link' ? 'other-link' : link.id, observation: null,
            domainHealth: [{ domainId: domain.id, domainRevision: mismatch === 'revision' ? domain.revision + 1 : domain.revision,
                facts, observations: [] }] }));
        return { bytesBase64: bytes.toString('base64'), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
    };
    const row = { ...createPlainMachineRowFixture({ id: 'controller', accountId: 'account' }), installationId: 'installation' };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({ body: await createMachineReadBatchResponseFixture(body, () => row).json() }) });
    const actionId = 'deployments.health.current';
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        return { body: { v: 1, token: 'current-domain-proof', binding: { serverIdentityId: 'srv_current_edge', accountId: 'account',
            authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId: envelope.requestId,
            target: { kind: 'machine', machineId: 'controller' }, machineId: 'controller', installationId: 'installation',
            custodianAccountId: 'account', accountEncryptionMode: 'plain',
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
    } });
    let unavailable = false;
    let deliver: (() => void) | undefined;
    const methods: string[] = [];
    homes.answer(serverId, actionPath, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        expect(envelope.input).toMatchObject(input);
        const continuation = envelope.resourceContinuation;
        if (continuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) throw new Error('Expected a current-health Resource read');
        methods.push(continuation.method);
        const result = unavailable ? { ok: false, code: 'machine_unavailable', reason: 'unavailable' }
            : { ok: true, resource: reference, contentType: 'application/json', ...content() };
        return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true, result } } };
    } });
    const socket = installHostResourceWatchSocket({ actionId, digest: () => content().digest, onOpen(watch) {
        deliver = () => watch.invalidate(unavailable
            ? `sha256:${createHash('sha256').update('unavailable').digest('hex')}` : content().digest);
    } });
    const retirementCallbacks = new Set<() => void>();
    const lifetime = { scope: { serverId, accountId: 'account' }, isCurrent: () => true, onRetire(callback: () => void) {
        retirementCallbacks.add(callback);
        return { dispose() { retirementCallbacks.delete(callback); } };
    } };
    const transport = createDeploymentReadTransport(lifetime);
    const abort = new AbortController();
    let items: readonly DeploymentDomainReadItemV1[] = [item];
    const stop = transport.observeDomainHealth!(lifetime.scope, environment.id, items, next => { items = next; }, {
        signal: abort.signal,
        ...(reuseDetail ? { environmentDetail: { environment, runtimeTargetLink: link } } : {}),
    });
    try {
        await vi.waitFor(() => expect(items[0]).toMatchObject({ title: item.title, health: facts }));
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        unavailable = true;
        deliver?.();
        await vi.waitFor(() => expect(items[0]).toMatchObject({ domain, health: facts, healthUnavailableReason: 'machine_unavailable' }));
        expect(methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ)).toHaveLength(2);
        const environmentReads = homes.requests.filter(request => new URL(request.path, request.serverUrl).pathname === environmentPath);
        if (reuseDetail) expect(environmentReads).toHaveLength(0);
        else expect(environmentReads.length).toBeGreaterThan(0);
        expect(homes.requests.some(request => request.path.startsWith('/v1/artifacts'))).toBe(false);
        if (reuseDetail) {
            unavailable = false;
            for (const mismatchKind of ['environment', 'link', 'revision'] as const) {
                const previousReadCount = methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ).length;
                await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
                mismatch = mismatchKind;
                deliver?.();
                await vi.waitFor(() => expect(methods.filter(method => method === RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ))
                    .toHaveLength(previousReadCount + 1));
                await vi.waitFor(() => expect(items[0]).toMatchObject({ domain, health: undefined, healthUnavailableReason: 'coverage_unavailable' }));
            }
        }
    } finally { abort.abort(); stop(); socket.mockRestore(); }
    expect(retirementCallbacks.size).toBe(0);
});

it('keeps Domain metadata without observing a withdrawn runtime through a surviving controller', async () => {
    const link = createDeploymentTargetLinkHeaderV1({ machines: [], members: [] });
    const environment = createDeploymentEnvironmentHeaderV1({
        id: link.environmentId, serverId, controllerMachineId: 'surviving-controller', runtimeTargetLinkId: link.id,
    });
    homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, {
        body: { ok: true, environment, targetLinks: [link] },
    });
    const domain = DeploymentDomainHeaderV1Schema.parse({
        v: 1, id: 'preserved-domain', environmentId: environment.id, targetLinkId: link.id, revision: 1,
        state: 'active', contentArtifactId: 'domain-content', contentHeaderVersion: 1,
        contentBodyVersion: 1, createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1,
    });
    const item: DeploymentDomainReadItemV1 = { domain, title: 'Application', content: {
        hostname: 'app.test', target: { service: 'web', containerPort: 80 },
    } };
    const scope = { serverId, accountId: 'account' };
    const transport = createDeploymentReadTransport({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) });
    const publish = vi.fn();
    const close = transport.observeDomainHealth!(scope, environment.id, [item], publish, { signal: new AbortController().signal });
    try {
        await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith([
            { ...item, health: undefined, healthUnavailableReason: 'coverage_unavailable' },
        ]));
        expect(homes.requests.some(request => request.path.startsWith('/v1/actions/'))).toBe(false);
    } finally { close(); }
});

it('has nothing to read on a computer for an app that runs on a platform', async () => {
    const link = createDeploymentTargetLinkHeaderV1({ targetKind: 'workers', machines: [], members: [],
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.cloudflare', localId: 'workers' } } });
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId, runtimeTargetLinkId: link.id }),
        targetLinks: [{ targetLink: link }] });
    const scope = { serverId, accountId: 'account' };
    const transport = createDeploymentReadTransport({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) });
    const abort = new AbortController();
    const publish = vi.fn();
    transport.observeEnvironmentHealth!(scope, { ...detail, runtimeTargetLink: link, builtInUrls: null, memberVersions: {}, secretRevisions: [] },
        publish, { signal: abort.signal });
    try {
        await vi.waitFor(() => expect(publish).toHaveBeenLastCalledWith(
            expect.objectContaining({ status: 'ready', members: [] }), expect.objectContaining({ status: 'unknown', n: 0 })));
        expect(publish.mock.calls.map(([feed]) => feed.status)).not.toContain('unavailable');
    } finally { abort.abort(); }
});

it('shares current edge health between a three-Environment list and the selected page', async () => {
    const base = createDeploymentEnvironmentDetailV1();
    const link = createDeploymentTargetLinkHeaderV1({ machines: ['joining'],
        members: [{ machineId: 'joining', installationId: 'joining-installation', state: 'joining' }] });
    const detail = { ...base, environment: { ...base.environment, serverId, protection: 'production' as const, controllerMachineId: 'controller',
        runtimeTargetLinkId: link.id, ingress: { kind: 'edgeCaddy' as const, edgeMachineId: 'edge' } },
        runtimeTargetLink: link, builtInUrls: null, memberVersions: {}, secretRevisions: [] };
    const input = { serverId, machineId: 'controller', environmentId: detail.environment.id, targetLinkId: link.id };
    const reference = { hostRead: 'deployments.health.edge', input };
    const proof = { environmentId: detail.environment.id, targetLinkId: link.id, targetLinkRevision: link.revision,
        machineId: 'edge', role: 'edge', status: 'up' as 'up' | 'down', observedAtMs: 100,
        source: { kind: 'domain', observerMachineId: 'controller' } };
    let observation: typeof proof | null = proof;
    const content = () => {
        const bytes = Buffer.from(JSON.stringify({ ok: true, environmentId: detail.environment.id, targetLinkId: link.id, observation }));
        return { bytesBase64: bytes.toString('base64'), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const };
    };
    const row = { ...createPlainMachineRowFixture({ id: 'controller', accountId: 'account' }), installationId: 'installation' };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, () => row).json(),
    }) });
    const actionId = 'deployments.health.current';
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        return { body: { v: 1, token: 'current-edge-proof', binding: {
            serverIdentityId: 'srv_current_edge', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
            actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'controller' },
            machineId: 'controller', installationId: 'installation', custodianAccountId: 'account', accountEncryptionMode: 'plain',
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, input),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
    } });
    let deliver: (() => void) | undefined;
    let reads = 0;
    homes.answer(serverId, actionPath, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        if (envelope.resourceContinuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) throw new Error('Expected a current-edge Resource read');
        reads++;
        return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true,
            result: { ok: true, resource: reference, contentType: 'application/json', ...content() } } } };
    } });
    const socket = installHostResourceWatchSocket({ actionId, digest: () => content().digest,
        baseline: () => [{ contentType: 'application/json', ...content() }],
        onOpen(watch) { deliver = () => watch.invalidate(content().digest); },
    });
    let aggregate: DeploymentEnvironmentHealthAggregateV1 | undefined;
    const abort = new AbortController();
    const retirementCallbacks = new Set<() => void>();
    const scope = { serverId, accountId: 'account' };
    const transport = createDeploymentReadTransport({ scope,
        isCurrent: () => true, onRetire: callback => {
            retirementCallbacks.add(callback);
            return { dispose() { retirementCallbacks.delete(callback); } };
        } });
    const rows = [
        { title: 'API', environment: detail.environment, runtimeTargetLink: link },
        { title: 'Status', environment: createDeploymentEnvironmentHeaderV1({ serverId, id: 'status' }) },
        { title: 'Billing', environment: createDeploymentEnvironmentHeaderV1({ serverId, id: 'billing' }) },
    ];
    const rowFacts = new Map<string, DeploymentEnvironmentHealthAggregateV1 | undefined>();
    const edgeStates: string[] = [];
    const stopCollection = transport.observeEnvironmentCollectionHealth!(scope, rows, (id, value) => {
        rowFacts.set(id, value);
        if (id === detail.environment.id && value) edgeStates.push(value.status);
    }, { signal: abort.signal });
    try {
        expect(edgeStates).not.toContain('down');
        await vi.waitFor(() => expect(rowFacts.get(detail.environment.id)).toMatchObject({ status: 'up' }));
        // The saved-check read can settle before the edge answers. Its initial unknown is quiet.
        expect(edgeStates.filter(state => state !== 'unknown')).toEqual(['up']);
        expect(rowFacts.size).toBe(3);
        transport.observeEnvironmentHealth!(scope, detail, (_feed, value) => { aggregate = value; }, { signal: abort.signal });
        expect(aggregate).toBe(rowFacts.get(detail.environment.id));
        expect(reads).toBe(0);
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        const healthy = deliver;
        observation = { ...proof, status: 'down', observedAtMs: 101 };
        healthy?.();
        await vi.waitFor(() => {
            expect(rowFacts.get(detail.environment.id)).toMatchObject({ status: 'down', edgeUnreachable: true });
            expect(aggregate).toBe(rowFacts.get(detail.environment.id));
        });
        expect(edgeStates.filter(state => state === 'down')).toHaveLength(1);
        expect(reads).toBe(1);
        expect(deliver).toBe(healthy);
        observation = null;
        healthy?.();
        await vi.waitFor(() => expect(aggregate).toMatchObject({ members: [{ machineId: 'edge', status: 'unknown' }] }));
        observation = proof;
        healthy?.();
        await vi.waitFor(() => expect(aggregate).toMatchObject({ members: [{ machineId: 'edge', status: 'up' }] }));
        observation = { ...proof, targetLinkRevision: link.revision + 1 };
        deliver?.();
        await vi.waitFor(() => expect(aggregate).toMatchObject({ members: [{ machineId: 'edge', status: 'unknown' }] }));
    } finally { abort.abort(); stopCollection(); socket.mockRestore(); }
    expect(retirementCallbacks.size).toBe(0);
});

it('shares one deployments.health.edge binding between Overview and Domains on the same Environment and link', async () => {
    const base = createDeploymentEnvironmentDetailV1();
    const link = createDeploymentTargetLinkHeaderV1({ machines: ['joining'],
        members: [{ machineId: 'joining', installationId: 'joining-installation', state: 'joining' }] });
    const detail = { ...base, environment: { ...base.environment, serverId, protection: 'production' as const, controllerMachineId: 'controller',
        runtimeTargetLinkId: link.id, ingress: { kind: 'edgeCaddy' as const, edgeMachineId: 'edge' } },
        runtimeTargetLink: link, builtInUrls: null, memberVersions: {}, secretRevisions: [] };
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'selected-domain', environmentId: detail.environment.id,
        targetLinkId: link.id, revision: 1, state: 'active', contentArtifactId: 'domain-content', contentHeaderVersion: 1,
        contentBodyVersion: 1, createdByAccountId: 'account', createdAtMs: 1, updatedAtMs: 1 });
    const item: DeploymentDomainReadItemV1 = { domain, title: 'Application', content: {
        hostname: 'app.test', target: { service: 'web', containerPort: 80 } } };
    const domainFacts = { availability: 'observed', unavailableReason: null, observedAt: 1000, vantage: 'outside',
        certificate: { state: 'valid', expiresAt: 9000 }, needsYou: null } as const;
    const proof = { environmentId: detail.environment.id, targetLinkId: link.id, targetLinkRevision: link.revision,
        machineId: 'edge', role: 'edge', status: 'up' as 'up' | 'down', observedAtMs: 100,
        source: { kind: 'domain', observerMachineId: 'controller' } };
    let observation: typeof proof | null = proof;
    let refuseDomain = false;
    const content = () => {
        const bytes = Buffer.from(JSON.stringify({ ok: true, environmentId: detail.environment.id, targetLinkId: link.id,
            observation,
            domainHealth: refuseDomain ? [] : [{ domainId: domain.id, domainRevision: domain.revision, facts: domainFacts, observations: [] }],
            ...(refuseDomain ? { domainHealthRefusals: [{ domainId: domain.id, reason: 'deployment_access_denied' }] } : {}) }));
        return { bytesBase64: bytes.toString('base64'), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` };
    };
    const row = { ...createPlainMachineRowFixture({ id: 'controller', accountId: 'account' }), installationId: 'installation' };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, () => row).json(),
    }) });
    const actionId = 'deployments.health.current';
    const actionPath = `/v1/actions/${actionId}`;
    homes.answer(serverId, `${actionPath}/execution-authorization`, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        return { body: { v: 1, token: 'shared-edge-proof', binding: {
            serverIdentityId: 'srv_current_edge', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
            actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId: 'controller' },
            machineId: 'controller', installationId: 'installation', custodianAccountId: 'account', accountEncryptionMode: 'plain',
            deploymentReadAdmission: projectDeploymentReadAdmissionV1(actionId, envelope.input),
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
    } });
    let deliver: (() => void) | undefined;
    let reads = 0;
    let watchOpens = 0;
    homes.answer(serverId, actionPath, { select: body => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        if (envelope.resourceContinuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) throw new Error('Expected a current-edge Resource read');
        reads++;
        return { body: { v: 1, actionId, requestId: envelope.requestId, execution: { ok: true,
            result: { ok: true, resource: envelope.resourceContinuation.params.resource, contentType: 'application/json', ...content() } } } };
    } });
    const socket = installHostResourceWatchSocket({ actionId, digest: () => content().digest, onOpen(watch) {
        watchOpens++;
        deliver = () => watch.invalidate(content().digest);
    } });
    const createBinding = machineServiceResource.createMachineServiceResourceBinding;
    const edgeBindings: unknown[] = [];
    const measureBindings = vi.spyOn(machineServiceResource, 'createMachineServiceResourceBinding').mockImplementation(input => {
        if (input.reference.hostRead === 'deployments.health.edge') edgeBindings.push(input.reference.input);
        return createBinding(input);
    });
    const abort = new AbortController();
    const scope = { serverId, accountId: 'account' };
    const transport = createDeploymentReadTransport({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) });
    let items: readonly DeploymentDomainReadItemV1[] = [item];
    let aggregate: DeploymentEnvironmentHealthAggregateV1 | undefined;
    const stopDomains = transport.observeDomainHealth!(scope, detail.environment.id, items, next => { items = next; }, {
        signal: abort.signal, environmentDetail: { environment: detail.environment, runtimeTargetLink: link },
    });
    const stopOverview = transport.observeEnvironmentHealth!(scope, detail, (_feed, value) => { aggregate = value; }, { signal: abort.signal });
    try {
        await vi.waitFor(() => {
            expect(items[0]).toMatchObject({ health: domainFacts });
            expect(aggregate).toMatchObject({ status: 'up' });
        });
        expect(edgeBindings).toHaveLength(1);
        expect(reads).toBe(1);
        expect(watchOpens).toBe(1);
        await vi.waitFor(() => expect(deliver).toBeTypeOf('function'));
        observation = { ...proof, status: 'down', observedAtMs: 101 };
        refuseDomain = true;
        deliver?.();
        await vi.waitFor(() => expect(aggregate).toMatchObject({ status: 'down', edgeUnreachable: true }));
        expect(items[0]).toMatchObject({ health: undefined, healthUnavailableReason: 'deployment_access_denied' });
        expect(watchOpens).toBe(1);
    } finally {
        abort.abort();
        stopOverview();
        stopDomains();
        measureBindings.mockRestore();
        socket.mockRestore();
    }
});

type NativeRow = 'running' | 'gone' | 'stopped' | 'unread';
it.each([
    { says: 'every service lost its containers', machines: [{ app: 'gone', db: 'gone' }], status: 'down', cause: 'notRunning', outage: 'down' },
    { says: 'the service behind the address was stopped', machines: [{ app: 'stopped', db: 'running' }], status: 'down', cause: 'stopped', outage: 'stopped' },
    { says: 'only another service is gone', machines: [{ app: 'running', db: 'gone' }], status: 'down', cause: 'notRunning', outage: null },
    { says: 'Docker did not answer', machines: [{ app: 'unread', db: 'unread' }], status: 'unknown', cause: undefined, outage: null },
    { says: 'another computer still runs it', machines: [{ app: 'gone', db: 'gone' }, { app: 'running', db: 'running' }],
        status: 'degraded', cause: 'notRunning', outage: null },
    { says: 'the only other computer does not answer', machines: [{ app: 'gone', db: 'gone' }, null],
        status: 'degraded', cause: 'notRunning', outage: null },
] as const satisfies readonly { machines: readonly ({ app: NativeRow; db: NativeRow } | null)[]; [key: string]: unknown }[])(
    'reads what an Environment runs from its containers: $says', async ({ machines, status, cause, outage }) => {
    const actionId = 'machines.services.list';
    const members = machines.map((_, index) => ({ machineId: `native-${index}`, installationId: 'installation', state: 'active' as const }));
    const link = createDeploymentTargetLinkHeaderV1({ machines: members.map(member => member.machineId), members, activeDeploymentId: 'serving' });
    const base = createDeploymentEnvironmentDetailV1();
    const detail = { ...base, environment: { ...base.environment, serverId, runtimeTargetLinkId: link.id, ingress: undefined },
        runtimeTargetLink: link, builtInUrls: null, memberVersions: {}, secretRevisions: [] };
    const environmentId = detail.environment.id;
    // What the computer's row projection answers for each state (machineServiceRowProjection.ts).
    const native: Record<NativeRow, Record<string, unknown>> = {
        running: { state: 'running', runningCopies: 1, health: { status: 'unknown', observedAtMs: 1, freshness: 'current', reason: 'running_unverified' } },
        gone: { state: 'unhealthy', runningCopies: 0, health: { status: 'unknown', observedAtMs: null, freshness: 'unavailable', reason: 'coverage_unavailable' } },
        stopped: { state: 'stopped', runningCopies: 0, health: { status: 'down', observedAtMs: 1, freshness: 'current', reason: 'stopped' } },
        unread: { state: 'unhealthy', health: { status: 'unknown', observedAtMs: null, freshness: 'unavailable', reason: 'coverage_unavailable' } },
    };
    const contentOf = (machineId: string) => {
        const services = Object.entries(machines[Number(machineId.split('-')[1])] ?? {}).map(([name, state]) => ({
            serviceId: `instance/${name}`, name, authority: 'project', lifecyclePurpose: 'deployment', generation: 'generation', environmentId,
            deployment: { deploymentId: 'serving', installationId: 'installation', service: { kind: 'deployment', machineId, environmentId,
                environmentInstanceId: 'instance', composeService: name, serviceId: `instance/${name}` } },
            capabilities: { start: true, stop: true, restart: true, logs: true, accounting: true }, ...native[state],
        }));
        const bytes = Buffer.from(JSON.stringify({ kind: 'snapshot', services }));
        return { bytesBase64: bytes.toString('base64'), digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` as const };
    };
    const row = { ...createPlainMachineRowFixture({ id: 'native-0', accountId: 'account' }), installationId: 'installation' };
    homes.answer(serverId, 'POST /v1/machines/read-batch', { select: async body => ({
        body: await createMachineReadBatchResponseFixture(body, id => ({ ...row, id })).json(),
    }) });
    const machineOf = (body: unknown) => {
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse((body as { envelope: unknown }).envelope);
        if (envelope.target?.kind !== 'machine') throw new Error('Expected a Machine Services target');
        return { envelope, machineId: envelope.target.machineId };
    };
    homes.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
        const { envelope, machineId } = machineOf(body);
        return { body: { v: 1, token: 'native-proof', binding: {
            serverIdentityId: 'srv_current_edge', accountId: 'account', authentication: { kind: 'account', tokenEpoch: 0 },
            actionId, requestId: envelope.requestId, target: { kind: 'machine', machineId }, machineId, installationId: 'installation',
            custodianAccountId: 'account', accountEncryptionMode: 'plain',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } } };
    } });
    homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
        const { envelope, machineId } = machineOf(body);
        if (envelope.resourceContinuation?.method !== RPC_METHODS.DAEMON_PLUGIN_UI_RESOURCE_READ) throw new Error('Expected a Machine Services read');
        return { body: { v: 1, actionId, requestId: envelope.requestId, execution: machines[Number(machineId.split('-')[1])] === null
            ? { ok: false, errorCode: 'machine_unavailable', error: 'machine_unavailable' }
            : { ok: true, result: { ok: true, resource: envelope.resourceContinuation.params.resource,
                contentType: 'application/json', ...contentOf(machineId) } } } };
    } });
    const socket = installHostResourceWatchSocket(resource => {
        if (resource.hostRead !== actionId) throw new Error('Expected a Machine Services watch');
        return { actionId, digest: () => contentOf(resource.input.machineId).digest };
    });
    const abort = new AbortController();
    const scope = { serverId, accountId: 'account' };
    const publish = vi.fn<Parameters<NonNullable<ReturnType<typeof createDeploymentReadTransport>['observeEnvironmentHealth']>>[2]>();
    createDeploymentReadTransport({ scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) })
        .observeEnvironmentHealth!(scope, detail, publish, { signal: abort.signal });
    try {
        await vi.waitFor(() => {
            const [feed, aggregate] = publish.mock.lastCall!;
            expect(feed.members.map(member => member.services.length)).toEqual(machines.map(machine => machine ? 2 : 0));
            expect(feed.members.every(member => member.status !== 'loading')).toBe(true);
            expect(aggregate).toMatchObject({ status });
        });
        const [feed] = publish.mock.lastCall!;
        expect(feed.leadingCause?.kind === 'service' ? feed.leadingCause.state : undefined).toBe(cause);
        expect(deploymentServingOutage(feed.members, 'app')).toBe(outage);
    } finally { abort.abort(); socket.mockRestore(); }
});

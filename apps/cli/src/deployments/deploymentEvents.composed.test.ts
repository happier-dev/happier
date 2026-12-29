import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext,
    type PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createDaemonExternalActionContributedInvoker } from '@/daemon/externalActions/createDaemonExternalActionContributedInvoker';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { AutomationEventAdmitInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { buildDeploymentAccountChangeV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { UpdateBodySchema } from '@happier-dev/protocol/updates';
import { createDeploymentReceiptEventSourceAdapter, deploymentEventActions } from '../../../../packages/plugins/machine-services/src/deploymentEvents';
import { projectDeploymentReceiptInvalidationsForHost } from './receiptEventInvalidation';
import { projectAccountEntitiesInvalidationForHost } from '@/daemon/events/accountEntityInvalidation';
import type { DeploymentTargetRoleResultV1, JsonValue } from '@happier-dev/plugin-sdk';
import { plugin as cloudflare } from '../../../../packages/plugins/deploy-cloudflare/src/manifest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { observePagesDeployment } from '../../../../packages/plugins/deploy-cloudflare/src/platform/pages';
import { observeVercelDeployment } from '../../../../packages/plugins/deploy-vercel/src/platform/operations';
import { settleInterruptedDeploymentReceiptForHost } from './receiptRecovery';
import {
    hasRetainedPlatformDeploymentObservationForInput,
    observePlatformDeploymentReceiptOnceForHost,
    readRetainedPlatformDeploymentObservationForHost,
    retainPlatformDeploymentObservationForHost,
    waitForPlatformDeploymentReceiptForHost,
} from './pendingDeploy';
import { createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import { buildDeploymentReceiptCompletionWakeV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import { createDaemonDeploymentActionDeps } from './createDaemonDeploymentActionDeps';

const materialization = { pluginId: 'happier.machine.services', machineId: 'observer', materializationId: 'installed' };
const setupInput = { v: 1 as const, serverId: 'home', environmentId: 'env' };
const config = { ...setupInput, observingSince: 2 };
const definition = (event: string): PluginCheckpointedEventSourceDefinitionV1 => ({
    automationId: '11111111-1111-4111-8111-111111111111', triggerId: 'deployment-trigger', triggerRevision: 1,
    sourceSelectorId: '22222222-2222-4222-8222-222222222222', eventRef: { pluginId: materialization.pluginId, localId: event },
    sourceInstanceId: `deployment:${event}`, sourceContractVersion: 1, sourceConfig: config,
    observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization }, filter: null, maximumObservationAgeMs: null,
});
// Only a receipt a computer accepted is observed at its provider.
const acceptedExecution = { v: 1 as const, controller: { machineId: 'controller', installationId: 'installation' } };
function fixture(event: string | readonly string[] = 'deployment-failed', pageSize?: number, nativeCompletion = false) {
    let currentDefinitions = typeof event === 'string' ? [definition(event)] : event.map(definition);
    const failed = createDeploymentReceiptHeaderV1({ id: 'failed', environmentId: 'env', state: 'failed',
        requestedAtMs: 1, startedAtMs: 2, settledAtMs: 3 });
    const rollback = createDeploymentReceiptHeaderV1({ ...failed, id: 'rollback', operation: 'rollback', state: 'succeeded' });
    const rows = [failed, rollback, { ...failed, id: 'running', state: 'running' as const, settledAtMs: undefined }];
    let safe = true;
    let domainState: 'pending' | 'active' | 'absent' | 'unavailable' = 'absent';
    // Home metadata only: the serving link and the Domains attached to it.
    const previewChild = { purpose: 'preview', previewTemplateEnvironmentId: 'template', runtimeTargetLinkId: rows[0].targetLinkId };
    const previewLink = () => ({ id: rows[0].targetLinkId, environmentId: 'env', role: 'runtime', targetKind: 'ownServer',
        source: { kind: 'host', id: 'own-server' }, activeDeploymentId: rows[0].id });
    const previewDomains = () => domainState === 'absent' ? [] : [{ id: 'domain', environmentId: 'env', revision: 1,
        targetLinkId: rows[0].targetLinkId, state: domainState }];
    const reads: string[] = [];
    const admissions: ReturnType<typeof AutomationEventAdmitInputV1Schema.parse>[] = [];
    const listeners = new Map<string, Set<(event: { payload: JsonValue }) => void | Promise<void>>>();
    const execute = vi.fn(async (id: string, input: Record<string, unknown>) => {
        if (id === 'automation.event.sources.list') return { kind: 'page', revision: '1', definitions: currentDefinitions, nextCursor: null };
        if (id === 'automation.event.source.status.report') return { kind: 'reported' };
        if (id === 'automation.event.admit') {
            const request = AutomationEventAdmitInputV1Schema.parse(input); admissions.push(request);
            return { results: safe ? request.definitions.map(() => ({ kind: 'admitted', checkpointSafe: true, runId: 'run' })) : [] };
        }
        if (id === 'deployments.receipts.list') {
            const selected = rows.filter(row => (!input.state || row.state === input.state)
                && (!input.operation || row.operation === input.operation)
                && (!input.inProgressOnly || row.state === 'running'));
            const offset = input.cursor ? Number(input.cursor) : 0;
            const items = pageSize === undefined ? input.cursor ? selected.slice(1) : selected.slice(0, 1)
                : selected.slice(offset, offset + pageSize);
            reads.push(...items.map(row => row.id));
            return { ok: true, items, nextCursor: pageSize === undefined
                ? input.cursor || selected.length < 2 ? null : '1'
                : offset + pageSize < selected.length ? String(offset + pageSize) : null };
        }
        if (id === 'deployments.receipts.get') {
            const deployment = rows.find(row => row.id === input.deploymentId && row.environmentId === input.environmentId);
            if (!deployment) return { ok: false, error: 'deployment_unavailable' };
            return { ok: true, deployment,
                failureSummary: deployment.state === 'failed' ? { code: 'build_failed', phase: 'build' } : null };
        }
        if (id === 'deployments.domains.list' && domainState === 'unavailable') return { ok: false, error: 'deployment_unavailable' };
        if (id === 'deployments.domains.list') return { ok: true, domains: previewDomains(), nextCursor: null };
        if (id === 'deployments.environments.get') return { ok: true, environment: { id: input.environmentId, revision: 1, projectSourceId: 'source',
            ...(input.environmentId === 'env' ? previewChild : { purpose: 'standard' }) }, targetLinks: [previewLink()] };
        if (id === 'deployments.environments.list') return { ok: true,
            items: [{ id: 'env', revision: 1, ...previewChild, projectSourceId: 'source' }], currentDeployments: rows.slice(0, 1),
            runtimeTargetLinks: [previewLink()], liveAddressDomains: previewDomains(), nextCursor: null };
        throw new Error(`Unexpected Action ${id}`);
    });
    // Host Actions and authenticated Event delivery are genuine plugin boundaries.
    // The receipt source, SDK runner and admission normalization remain real.
    const context = { plugin: { id: materialization.pluginId, version: '0.0.0' },
        contribution: { id: 'deployment-receipt-observer', qualifiedId: `${materialization.pluginId}/backgroundServices/deployment-receipt-observer` },
        surface: 'background', invokedAtMs: 10, materialization, signal: new AbortController().signal,
        services: { actions: { execute }, events: { host: { subscribe: (target: { eventId: string },
            listener: (event: { payload: JsonValue }) => void | Promise<void>) => {
            const set = listeners.get(target.eventId) ?? new Set(); listeners.set(target.eventId, set); set.add(listener);
            return { dispose() { set.delete(listener); } };
        } } } },
    } as unknown as BackgroundServiceContext;
    const adapter = createDeploymentReceiptEventSourceAdapter(context.services.events.host, () => 10, nativeCompletion ? context : undefined);
    let wakeSubscription = adapter.subscribeWake?.(async () => {});
    const cycle = async (source = adapter, cycleContext = context) => {
        // The real runner owns its subscription during a finite cycle. Keep one
        // connected host delivery boundary between cycles, without overlapping it.
        wakeSubscription?.dispose();
        try { await runCheckpointedPluginEventObserverV1({ context: cycleContext, source, mode: 'once', now: () => 10 }); }
        finally { wakeSubscription = source.subscribeWake?.(async () => {}); }
    };
    return { context, adapter, execute, admissions, rows, reads, cycle, safe(value: boolean) { safe = value; },
        subscriptions(eventId: string) { return listeners.get(eventId)?.size ?? 0; },
        sources(definitions: PluginCheckpointedEventSourceDefinitionV1[]) { currentDefinitions = definitions; },
        configure(sourceConfig: typeof config & { previewChildren?: true }) { currentDefinitions = currentDefinitions.map(current => ({ ...current, sourceConfig })); },
        async accountWake(entityIds: string[]) {
            await cycle();
            const events = await projectDeploymentReceiptInvalidationsForHost({ t: 'account-change', entityIds }, async () => 'home');
            for (const event of events) {
                for (const listener of listeners.get(event.eventId) ?? []) await listener(event);
            }
            await cycle();
        },
        async wake(environmentId = 'env', deploymentId = 'failed') {
            for (const listener of listeners.get('@happier/deployment/receipt-invalidated') ?? []) await listener({ payload: { serverId: 'home', environmentId, deploymentId } });
        },
        setDomain(state: typeof domainState) { domainState = state; },
        async deploymentChanged(environmentId = 'env', deploymentId?: string) {
            const change = buildDeploymentAccountChangeV1({ environmentId, deploymentId, projectSourceId: 'source', revision: 1 });
            const event = projectAccountEntitiesInvalidationForHost({ t: 'account-change', entityIds: [change.entityId] });
            if (!event) throw new Error('The Account feed must project the committed deployment invalidation');
            for (const listener of listeners.get(event.eventId) ?? []) await listener(event);
        },
        async reconnect() {
            for (const listener of listeners.get('@happier/automation/event-sources-invalidated') ?? []) await listener({ payload: { reason: 'reconnect', definitionsChanged: false } });
        } };
}
describe('deployment receipt Events through canonical admission', () => {
    it('settles an accepted Deploy from its committed receipt wake while catch-up cannot read Home', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1 });
        const serverId = 'home';
        const environmentId = header.environmentId;
        const deploymentId = header.id;
        const reads: AbortSignal[] = [];
        const result = waitForPlatformDeploymentReceiptForHost({ serverId, events, context: {
            signal: controller.signal, operationAcceptance: { operationId: header.actionOperationId, accept() {} },
        }, initial: { ok: true, environmentId, deploymentId, revision: 1, deploymentRevision: 1, state: 'running' } }, {
            readReceipt: (signal = controller.signal) => new Promise<never>((_, reject) => {
                reads.push(signal);
                signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            }),
            async readEnvironmentRevision() { return 3; },
        });
        const failure = result.catch(() => undefined);
        try {
            const change = buildDeploymentAccountChangeV1({ environmentId, deploymentId, revision: 2 });
            const completion = buildDeploymentReceiptCompletionWakeV1(environmentId, deploymentId, {
                state: 'failed', revision: 2, occurredAt: 10,
            });
            for (const event of await projectDeploymentReceiptInvalidationsForHost({ t: 'account-change',
                entityIds: [change.entityId, completion] }, async () => serverId)) events.publishHostEventEnvelope(event);
            await vi.waitFor(async () => {
                const pending = Symbol('pending');
                expect(await Promise.race([result, new Promise(resolve => setImmediate(() => resolve(pending)))])).toMatchObject({
                    ok: true, deploymentId, deploymentRevision: 2, state: 'failed',
                });
            }, { timeout: 500 });
            expect(reads.map(signal => signal.aborted)).toEqual([true]);
        } finally {
            controller.abort();
            await failure;
        }
    });

    it('keeps the accepted Deploy wait on receipt commits and runs one observation per wake through the per-receipt observation owner', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'running', revision: 1 });
        const serverId = 'home';
        const environmentId = header.environmentId;
        const deploymentId = header.id;
        const key = { serverId, environmentId, deploymentId };
        const admittedPluginCaller = { kind: 'plugin' as const, pluginId: materialization.pluginId };
        let currentState: 'running' | 'succeeded' = 'running';
        let vendorCalls = 0;
        let releaseVendor!: () => void;
        const vendorGate = new Promise<void>(resolve => { releaseVendor = resolve; });
        const releaseRetained = retainPlatformDeploymentObservationForHost([key], {
            observerPluginId: materialization.pluginId,
            context: { signal: controller.signal },
            readReceipt: async () => ({
                ok: true as const,
                deployment: createDeploymentReceiptHeaderV1({ ...header, state: currentState, revision: currentState === 'succeeded' ? 2 : 1,
                    ...(currentState === 'succeeded' ? { settledAtMs: 20 } : { settledAtMs: undefined }) }),
                cancellable: currentState === 'running',
            }),
            observeReceipt: async signal => observePlatformDeploymentReceiptOnceForHost(key, signal, async () => {
                vendorCalls += 1;
                await vendorGate;
                currentState = 'succeeded';
                const change = buildDeploymentAccountChangeV1({ environmentId, deploymentId, revision: 2 });
                const completion = buildDeploymentReceiptCompletionWakeV1(environmentId, deploymentId, {
                    state: 'succeeded', revision: 2, occurredAt: 20,
                });
                for (const event of await projectDeploymentReceiptInvalidationsForHost({ t: 'account-change',
                    entityIds: [change.entityId, completion] }, async () => serverId)) events.publishHostEventEnvelope(event);
                return { ok: true as const, result: { ok: true as const, environmentId, revision: 2, deploymentId, deploymentRevision: 2, state: 'succeeded' as const } };
            }),
        });
        const result = waitForPlatformDeploymentReceiptForHost({ serverId, events, context: {
            signal: controller.signal, operationAcceptance: { operationId: header.actionOperationId, accept() {} },
        }, initial: { ok: true, environmentId, deploymentId, revision: 1, deploymentRevision: 1, state: 'running' } }, {
            readReceipt: async () => createDeploymentReceiptHeaderV1({ ...header, state: currentState, revision: currentState === 'succeeded' ? 2 : 1,
                ...(currentState === 'succeeded' ? { settledAtMs: 20 } : { settledAtMs: undefined }) }),
            readEnvironmentRevision: async () => 3,
        });
        try {
            // The Action wait does not poll the vendor target on its own.
            await new Promise(resolve => setTimeout(resolve, 25));
            expect(vendorCalls).toBe(0);
            expect(hasRetainedPlatformDeploymentObservationForInput(key, admittedPluginCaller)).toBe(true);

            // Two overlapping observations for the same receipt coalesce to one vendor call.
            const retained = readRetainedPlatformDeploymentObservationForHost(key, admittedPluginCaller);
            expect(retained).not.toBeNull();
            const firstWake = retained!.observeReceipt(controller.signal);
            const secondWake = retained!.observeReceipt(controller.signal);
            releaseVendor();
            const [firstOutcome, secondOutcome] = await Promise.all([firstWake, secondWake]);
            expect(vendorCalls).toBe(1);
            expect(firstOutcome).toMatchObject({ ok: true, result: { state: 'succeeded', deploymentRevision: 2 } });
            expect(secondOutcome).toEqual(firstOutcome);

            // The accepted Deploy wait settles from the committed receipt invalidation.
            await expect(result).resolves.toMatchObject({
                ok: true, environmentId, deploymentId, deploymentRevision: 2, revision: 3, state: 'succeeded',
            });
        } finally {
            releaseRetained();
            controller.abort();
        }
        expect(hasRetainedPlatformDeploymentObservationForInput(key, admittedPluginCaller)).toBe(false);
        expect(readRetainedPlatformDeploymentObservationForHost(key, admittedPluginCaller)).toBeNull();
    });

    it('settles an active enrolled receipt after requester withdrawal through the retained observation owner with one observation per wake', async () => {
        const events = createStablePluginEventsBroker();
        const controller = new AbortController();
        const f = fixture(['deployment-failed', 'deployment-succeeded']);
        const serverId = 'home';
        const pending = createDeploymentReceiptHeaderV1({ id: 'withdrawn-deploy', environmentId: 'env', targetLinkId: 'target-link-1',
            state: 'running', revision: 1, requestedAtMs: 1, startedAtMs: 2, settledAtMs: undefined, acceptedExecution });
        f.rows.splice(0, f.rows.length, pending);
        const credentialPrincipal = { kind: 'account' as const, accountId: 'owner',
            purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'observe' }, purpose: 'deploy.manage' },
            target: { kind: 'account' as const, account: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                accountId: 'provider-account' } } };
        const periodMs = 1000;
        f.sources(['deployment-failed', 'deployment-succeeded'].map(event => ({ ...definition(event),
            sourceConfig: { ...config, targetLinkId: pending.targetLinkId, credentialPrincipal, periodMs } })));
        let now = 2000;
        let requesterWithdrawn = false;
        let vendorCalls = 0;
        let currentState: 'running' | 'succeeded' = 'running';
        const key = { serverId, environmentId: pending.environmentId, deploymentId: pending.id };
        const admittedPluginCaller = { kind: 'plugin' as const, pluginId: materialization.pluginId };
        const releaseRetained = retainPlatformDeploymentObservationForHost([key], {
            observerPluginId: materialization.pluginId,
            context: { signal: controller.signal },
            readReceipt: async () => ({
                ok: true as const,
                deployment: createDeploymentReceiptHeaderV1({ ...pending, state: currentState, revision: currentState === 'succeeded' ? 2 : 1,
                    ...(currentState === 'succeeded' ? { settledAtMs: now } : { settledAtMs: undefined }) }),
                cancellable: currentState === 'running',
            }),
            observeReceipt: async signal => observePlatformDeploymentReceiptOnceForHost(key, signal, async () => {
                vendorCalls += 1;
                if (vendorCalls >= 2) {
                    currentState = 'succeeded';
                    f.rows[0] = createDeploymentReceiptHeaderV1({ ...pending, state: 'succeeded', revision: 2, settledAtMs: now });
                    const change = buildDeploymentAccountChangeV1({ environmentId: pending.environmentId, deploymentId: pending.id, revision: 2 });
                    const completion = buildDeploymentReceiptCompletionWakeV1(pending.environmentId, pending.id, {
                        state: 'succeeded', revision: 2, occurredAt: now,
                    });
                    for (const event of await projectDeploymentReceiptInvalidationsForHost({ t: 'account-change',
                        entityIds: [change.entityId, completion] }, async () => serverId)) events.publishHostEventEnvelope(event);
                    return { ok: true as const, result: { ok: true as const, environmentId: pending.environmentId, revision: 2,
                        deploymentId: pending.id, deploymentRevision: 2, state: 'succeeded' as const } };
                }
                return { ok: true as const, result: { ok: true as const, environmentId: pending.environmentId, revision: 1,
                    deploymentId: pending.id, deploymentRevision: 1, state: 'running' as const } };
            }),
        });
        const baseExecute = f.execute.getMockImplementation()!;
        f.execute.mockImplementation(async (id: string, input: Record<string, unknown>) => {
            if (id === 'deployments.receipts.get' && requesterWithdrawn && input.deploymentId === pending.id) {
                const retained = readRetainedPlatformDeploymentObservationForHost(key, admittedPluginCaller);
                if (retained && currentState === 'running') return await retained.readReceipt(controller.signal);
                return { ok: false, error: 'deployment_unavailable' };
            }
            if (id === 'deployments.receipts.observe') {
                const retained = readRetainedPlatformDeploymentObservationForHost(key, admittedPluginCaller);
                if (!retained) return { ok: false, error: 'deployment_unavailable' };
                const outcome = await retained.observeReceipt(controller.signal);
                return outcome.ok ? outcome.result : outcome;
            }
            return baseExecute(id, input);
        });
        const waitPromise = waitForPlatformDeploymentReceiptForHost({ serverId, events, context: {
            signal: controller.signal, operationAcceptance: { operationId: pending.actionOperationId, accept() {} },
        }, initial: { ok: true, environmentId: pending.environmentId, deploymentId: pending.id, revision: 1, deploymentRevision: 1, state: 'running' } }, {
            readReceipt: async () => createDeploymentReceiptHeaderV1({ ...pending, state: currentState, revision: currentState === 'succeeded' ? 2 : 1,
                ...(currentState === 'succeeded' ? { settledAtMs: now } : { settledAtMs: undefined }) }),
            readEnvironmentRevision: async () => 3,
        });
        const waitFailure = waitPromise.catch(() => undefined);
        const adapter = createDeploymentReceiptEventSourceAdapter(f.context.services.events.host, () => now);
        try {
            // Wake 1 (before withdrawal): exactly one observation, receipt remains running.
            await runCheckpointedPluginEventObserverV1({ context: f.context, source: adapter, now: () => now, mode: 'once' });
            expect(vendorCalls).toBe(1);

            // Requester is removed from the Team while the receipt is still running.
            requesterWithdrawn = true;
            now += periodMs;

            // Wake 2 (after withdrawal): enrolled follower observes once via retained context and settles the receipt.
            await runCheckpointedPluginEventObserverV1({ context: f.context, source: adapter, now: () => now, mode: 'once' }).catch(() => undefined);
            expect(vendorCalls).toBe(2);
            await expect(waitPromise).resolves.toMatchObject({
                ok: true, environmentId: pending.environmentId, deploymentId: pending.id, deploymentRevision: 2, revision: 3, state: 'succeeded',
            });
        } finally {
            releaseRetained();
            controller.abort();
            await waitFailure;
        }
        // Once released, aborted/retired context is no longer retained.
        expect(hasRetainedPlatformDeploymentObservationForInput(key, admittedPluginCaller)).toBe(false);
    });

    it('refuses a different local plugin with the same receipt key on retained observe and get paths', async () => {
        const controller = new AbortController();
        const header = createDeploymentReceiptHeaderV1({ state: 'queued', revision: 1, settledAtMs: undefined });
        const key = { serverId: 'home', environmentId: header.environmentId, deploymentId: header.id };
        const admittedPluginCaller = { kind: 'plugin' as const, pluginId: materialization.pluginId };
        const otherPluginCaller = { kind: 'plugin' as const, pluginId: 'other.local.plugin' };
        const readReceipt = vi.fn(async () => ({ ok: true as const, deployment: header, cancellable: true }));
        const observeReceipt = vi.fn(async () => ({
            ok: true as const,
            result: { ok: true as const, environmentId: header.environmentId, revision: 1, deploymentId: header.id, deploymentRevision: 1, state: 'running' as const },
        }));
        const releaseRetained = retainPlatformDeploymentObservationForHost([key], {
            observerPluginId: materialization.pluginId,
            context: { signal: controller.signal },
            readReceipt,
            observeReceipt,
        });
        const axiosSpy = vi.spyOn(axios, 'request').mockResolvedValue({
            status: 200,
            data: { ok: false, error: 'deployment_unavailable' },
        });
        const acquire = vi.fn(async () => { throw new Error('Unexpected native effect'); });
        const deps = createDaemonDeploymentActionDeps({
            credentials: { token: 'fixture', encryption: null },
            serverId: 'home',
            serverHttpBaseUrl: 'https://home.test',
            machineId: 'controller',
            resolveRequesterIdentity: async () => { throw new Error('Unexpected requester identity lookup'); },
            runtime: { acquire, acquireCandidate: acquire },
        });
        try {
            // A different local plugin with the same key must NOT match the retained observation.
            expect(hasRetainedPlatformDeploymentObservationForInput(key, otherPluginCaller)).toBe(false);
            expect(readRetainedPlatformDeploymentObservationForHost(key, otherPluginCaller)).toBeNull();

            const otherObserve = await deps.prepareHostReviewedChildren({
                actionId: 'deployments.receipts.observe',
                input: key,
                context: { surface: 'plugin', actionCaller: otherPluginCaller, signal: controller.signal },
            });
            expect(observeReceipt).not.toHaveBeenCalled();
            expect(otherObserve).toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });

            const otherGet = await deps.deploymentAction('deployments.receipts.get', key, {
                surface: 'plugin',
                actionCaller: otherPluginCaller,
                signal: controller.signal,
            });
            expect(readReceipt).not.toHaveBeenCalled();
            expect(otherGet).toMatchObject({ ok: false, error: 'deployment_unavailable' });

            // The admitted observer plugin DOES match on all three seams.
            expect(hasRetainedPlatformDeploymentObservationForInput(key, admittedPluginCaller)).toBe(true);
            expect(readRetainedPlatformDeploymentObservationForHost(key, admittedPluginCaller)).not.toBeNull();

            const admittedObserve = await deps.prepareHostReviewedChildren({
                actionId: 'deployments.receipts.observe',
                input: key,
                context: { surface: 'plugin', actionCaller: admittedPluginCaller, signal: controller.signal },
            });
            expect(admittedObserve).not.toBeNull();
            expect(admittedObserve && 'executeAdmittedAction' in admittedObserve).toBe(true);
            if (admittedObserve && 'executeAdmittedAction' in admittedObserve && admittedObserve.executeAdmittedAction) {
                const outcome = await admittedObserve.executeAdmittedAction({
                    actionId: 'deployments.receipts.observe',
                    input: key,
                    context: { surface: 'plugin', actionCaller: admittedPluginCaller, signal: controller.signal },
                    execute: async () => ({ ok: false, errorCode: 'unexpected', error: 'unexpected' }),
                });
                expect(outcome).toMatchObject({ ok: true, result: { deploymentId: header.id, state: 'running' } });
            }
            expect(observeReceipt).toHaveBeenCalledTimes(1);

            const admittedGet = await deps.deploymentAction('deployments.receipts.get', key, {
                surface: 'plugin',
                actionCaller: admittedPluginCaller,
                signal: controller.signal,
            });
            expect(readReceipt).toHaveBeenCalledTimes(1);
            expect(admittedGet).toMatchObject({ ok: true, deployment: { id: header.id } });
        } finally {
            axiosSpy.mockRestore();
            releaseRetained();
            controller.abort();
        }
    });

    it('publishes recovered unknown and a later failed observation at their committed times for After Deploy', async () => {
        const f = fixture(['deployment-outcome-unknown'], 10, true);
        const controller = { machineId: 'controller', installationId: 'installation' };
        const running = createDeploymentReceiptHeaderV1({ id: 'interrupted', environmentId: 'env', revision: 2,
            state: 'running', requestedAtMs: 1, startedAtMs: 2, settledAtMs: undefined,
            acceptedExecution });
        f.rows.splice(0, f.rows.length, running);
        await f.cycle();
        expect(await settleInterruptedDeploymentReceiptForHost({ ...controller, nextAction: { operation: 'deploy', requestKey: 'new' },
            environmentId: 'env', accountId: 'account-owner', context: {} }, {
            readInProgress: async () => [running],
            readOperation: async () => null,
            readReceipt: async () => ({ content: { sourceIntent: { kind: 'stored', contentRevision: 1,
                composeDigest: `sha256:${'a'.repeat(64)}`, document: 'services: {}', profiles: [], services: [] },
                buildMachineId: controller.machineId, machines: [controller.machineId], onFailure: 'keepPartial',
                images: [], machineResults: [], steps: [] } }),
            writeTransition: async request => {
                expect(request).toMatchObject({ expectedRevision: 2, state: 'outcome_unknown' });
                f.rows[0] = createDeploymentReceiptHeaderV1({ ...running, state: request.state, revision: 3, settledAtMs: undefined });
                return { ok: true, deploymentId: running.id, deploymentRevision: 3, revision: 1,
                    state: request.state, environmentId: 'env' };
            },
        })).toBeNull();
        // The host boundary delivers the receipt metadata authored by the committed Home transition.
        await f.accountWake(['deployment-receipt:env:interrupted', 'deployment-receipt-completion:env:interrupted:outcome_unknown:3:7']);
        const native = () => f.admissions.filter(input => input.definitions.length === 0);
        expect(native()).toEqual([expect.objectContaining({
            eventRef: { pluginId: materialization.pluginId, localId: 'deployment-outcome-unknown' }, occurredAt: 7,
            payload: expect.objectContaining({ deploymentId: 'interrupted', receiptRevision: 3, state: 'outcome_unknown', observedAt: 7 }),
        })]);
        expect(f.admissions.filter(input => input.definitions.length > 0)).toEqual([expect.objectContaining({
            eventRef: { pluginId: materialization.pluginId, localId: 'deployment-outcome-unknown' }, occurredAt: 7,
        })]);
        f.rows[0] = createDeploymentReceiptHeaderV1({ ...running, state: 'failed', revision: 4, settledAtMs: 8 });
        await f.accountWake(['deployment-receipt:env:interrupted', 'deployment-receipt-completion:env:interrupted:failed:4:8']);
        expect(native()).toHaveLength(2);
        expect(native()[1]).toMatchObject({ eventRef: { localId: 'deployment-failed' }, occurredAt: 8,
            payload: { deploymentId: 'interrupted', receiptRevision: 4 } });
        f.rows.push(createDeploymentReceiptHeaderV1({ ...running, id: 'direct', state: 'failed', revision: 3, settledAtMs: 9 }));
        await f.accountWake(['deployment-receipt:env:direct', 'deployment-receipt-completion:env:direct:failed:3:9']);
        expect(native()).toHaveLength(3);
        expect(native()[2]).toMatchObject({ eventRef: { localId: 'deployment-failed' }, occurredAt: 9, payload: { deploymentId: 'direct' } });
    });
    it('pushes pending, ready, failure and retained cleanup receipts for one preview template without polling', async () => {
        const f = fixture('deployment-receipt-changed', 10);
        f.configure({ ...config, observingSince: 20, environmentId: 'template', previewChildren: true });
        f.rows.splice(0, f.rows.length, createDeploymentReceiptHeaderV1({ ...f.rows[0], id: 'preview',
            state: 'running', settledAtMs: undefined }));
        await f.cycle();
        expect(f.admissions.at(-1)).toMatchObject({ eventRef: { localId: 'deployment-receipt-changed' },
            payload: { environmentId: 'env', deploymentId: 'preview', state: 'running' } });
        for (const [state, operation, revision] of [['succeeded', 'deploy', 2], ['failed', 'deploy', 3], ['succeeded', 'teardown', 4]] as const) {
            f.rows[0] = createDeploymentReceiptHeaderV1({ ...f.rows[0], state, operation, revision, settledAtMs: revision + 2 });
            await f.deploymentChanged('env', 'preview'); await f.cycle();
            expect(f.admissions.at(-1)).toMatchObject({ payload: { environmentId: 'env', deploymentId: 'preview', state, operation,
                receiptRevision: revision } });
        }
        expect(f.admissions).toHaveLength(4);
        await f.deploymentChanged('unrelated', 'preview'); await f.cycle();
        expect(f.admissions).toHaveLength(4);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(0);
        expect(f.execute.mock.calls.find(([id]) => id === 'deployments.environments.list')?.[1]).toMatchObject({
            previewTemplateEnvironmentId: 'template', projectSourceId: 'source', includeDeleted: true });
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list')).toHaveLength(0);
    });
    it('reprojects the current receipt after a later serving Environment change without polling', async () => {
        const f = fixture('deployment-receipt-changed', 10);
        f.configure({ ...config, environmentId: 'template', previewChildren: true });
        f.setDomain('pending');
        f.rows.splice(0, f.rows.length, createDeploymentReceiptHeaderV1({ ...f.rows[0], id: 'preview', state: 'succeeded' }));
        expect(f.subscriptions('@happier/account/entities-invalidated')).toBe(0);
        await f.cycle();
        expect(f.subscriptions('@happier/account/entities-invalidated')).toBe(1);
        expect(f.admissions).toHaveLength(1);
        f.setDomain('active');
        await f.deploymentChanged(); await f.cycle();
        expect(f.admissions).toHaveLength(2);
        expect(f.admissions[1]).toMatchObject({ payload: { deploymentId: 'preview', receiptRevision: 1, state: 'succeeded' } });
        expect(f.admissions[1]!.occurrenceId).not.toBe(f.admissions[0]!.occurrenceId);
        await f.deploymentChanged(); await f.cycle();
        expect(f.admissions[2]!.occurrenceId).toBe(f.admissions[1]!.occurrenceId);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.domains.list')).toHaveLength(2);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.domains.get')).toHaveLength(0);
        f.execute.mockClear(); await f.cycle();
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.domains.list' || id === 'deployments.receipts.list')).toHaveLength(0);
        f.setDomain('unavailable'); await f.deploymentChanged(); await f.cycle();
        expect(f.admissions).toHaveLength(3);
        f.setDomain('absent'); await f.deploymentChanged(); await f.cycle();
        expect(f.admissions).toHaveLength(4);
        expect(f.admissions[3]!.occurrenceId).not.toBe(f.admissions[2]!.occurrenceId);
        expect(f.admissions[3]!.payload).not.toHaveProperty('targetUrl');
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(0);
        f.sources([]); await f.cycle();
        expect(f.subscriptions('@happier/account/entities-invalidated')).toBe(0);
    });
    it('keeps receipt reads separate across Homes and excludes sources assigned to another observer', async () => {
        const f = fixture('deployment-succeeded', 5);
        f.rows.splice(0, f.rows.length, createDeploymentReceiptHeaderV1({ ...f.rows[0], state: 'succeeded', requestedAtMs: 0, startedAtMs: 0, settledAtMs: 1 }));
        f.sources([
            definition('deployment-succeeded'),
            { ...definition('rollback-completed'), sourceConfig: { ...config, serverId: 'other-home' } },
            { ...definition('promotion-completed'), observationTransport: { kind: 'checkpointedPull',
                watcherMaterializationRef: { ...materialization, machineId: 'other-machine' } } },
        ]);
        await f.cycle();
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list').map(([, input]) => input.serverId))
            .toEqual(['home', 'other-home']);
        f.execute.mockClear();
        await f.wake('env', f.rows[0].id); await f.cycle();
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get').map(([, input]) => input.serverId))
            .toEqual(['home']);
        expect(f.admissions).toEqual([]);
    });
    it('reads receipt facts once for six outcomes and preserves independent occurrences and reconnect catch-up', async () => {
        const events = ['deployment-failed', 'rollback-completed', 'deployment-succeeded', 'promotion-completed',
            'deployment-cancelled', 'deployment-outcome-unknown'];
        const f = fixture(events, 5);
        const current = f.rows[0];
        f.rows.splice(0, f.rows.length, ...Array.from({ length: 15 }, (_, index) =>
            createDeploymentReceiptHeaderV1({ ...current, id: `historical-${index}`, state: 'succeeded', requestedAtMs: 0, startedAtMs: 0, settledAtMs: 1 })));
        const readCounts = () => ({
            list: f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list').length,
            get: f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get').length,
        });
        await f.cycle();
        expect(readCounts()).toEqual({ list: 3, get: 0 });
        expect(f.admissions).toEqual([]);
        f.execute.mockClear();
        await f.cycle(); await f.wake('unrelated-environment'); await f.cycle();
        expect(readCounts()).toEqual({ list: 0, get: 0 });
        f.rows[0] = createDeploymentReceiptHeaderV1({ ...f.rows[0], operation: 'rollback', settledAtMs: 3, revision: 2 });
        await f.wake('env', f.rows[0].id); await f.cycle();
        expect(readCounts()).toEqual({ list: 0, get: 1 });
        expect(f.admissions.map(row => row.eventRef.localId).sort()).toEqual(['deployment-succeeded', 'rollback-completed']);
        expect(new Set(f.admissions.map(row => row.occurrenceId)).size).toBe(2);
        const occurrences = f.admissions.map(row => row.occurrenceId);
        f.execute.mockClear();
        await f.reconnect(); await f.cycle();
        expect(readCounts()).toEqual({ list: 3, get: 0 });
        expect(f.admissions.slice(2).map(row => row.occurrenceId)).toEqual(occurrences);
    });
    it('keeps a newer invalidation pending while sibling occurrence checkpoints await admission', async () => {
        const f = fixture(['rollback-completed', 'deployment-succeeded']);
        f.rows.splice(0, f.rows.length, createDeploymentReceiptHeaderV1({ ...f.rows[0], state: 'succeeded', operation: 'rollback' }));
        f.safe(false);
        await f.cycle();
        const occurrences = f.admissions.map(row => row.occurrenceId);
        expect(occurrences).toHaveLength(2);
        f.rows[0] = createDeploymentReceiptHeaderV1({ ...f.rows[0], operation: 'promote', revision: 2, settledAtMs: 4 });
        await f.wake('env', f.rows[0].id);
        f.execute.mockClear(); f.safe(true);
        await f.cycle();
        expect(f.admissions.slice(2).map(row => row.occurrenceId)).toEqual(occurrences);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get')).toHaveLength(0);
        await f.cycle();
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get')).toHaveLength(1);
        expect(f.admissions.at(-1)).toMatchObject({ eventRef: { localId: 'deployment-succeeded' },
            payload: { state: 'succeeded', receiptRevision: 2, observedAt: 4 } });
    });
    it('retries a typed Home transition conflict at the same receipt revision', async () => {
        const f = fixture(['deployment-failed', 'deployment-succeeded']);
        const pending = createDeploymentReceiptHeaderV1({ ...f.rows[0], state: 'running', settledAtMs: undefined, acceptedExecution });
        f.rows.splice(0, f.rows.length, pending);
        const credentialPrincipal = { kind: 'account', accountId: 'owner',
            purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'observe' }, purpose: 'deploy.manage' },
            target: { kind: 'account', account: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                accountId: 'provider-account' } } };
        f.sources(['deployment-failed', 'deployment-succeeded'].map(event => ({ ...definition(event),
            sourceConfig: { ...config, targetLinkId: pending.targetLinkId, credentialPrincipal } })));
        let conflict = true;
        const context = { ...f.context, services: { ...f.context.services, actions: {
            execute: async (id: string, input: Record<string, unknown>) => {
                if (id !== 'deployments.receipts.observe') return f.execute(id, input);
                if (conflict) return { ok: false, error: 'deployment_conflict' };
                f.rows[0] = createDeploymentReceiptHeaderV1({ ...pending, revision: pending.revision + 1,
                    state: 'succeeded', settledAtMs: 10 });
                return { ok: true, state: 'succeeded' };
            },
        } } } as unknown as BackgroundServiceContext;
        const adapter = createDeploymentReceiptEventSourceAdapter(context.services.events.host, () => 10);
        await f.cycle(adapter, context);
        expect(f.rows[0]).toMatchObject({ state: 'running', revision: pending.revision });
        conflict = false;
        await f.wake(pending.environmentId, pending.id);
        await f.cycle(adapter, context);
        expect(f.rows[0]).toMatchObject({ state: 'succeeded', revision: pending.revision + 1 });
    });
    it.each(['pages', 'vercel-preview', 'vercel-production'] as const)(
        'follows the ordinary %s receipt at its saved cadence, resumes on adoption and goes idle at success',
        async target => {
            const periodMs = 1000;
            let now = 10;
            const f = fixture(['deployment-failed', 'deployment-succeeded']);
            const pending = createDeploymentReceiptHeaderV1({ acceptedExecution, ...f.rows[0], state: 'queued', settledAtMs: undefined });
            f.rows.splice(0, f.rows.length, pending);
            const pages = target === 'pages';
            const preview = target === 'vercel-preview';
            const providerEnvironment = preview ? 'preview' : 'production';
            const providerDeploymentId = 'provider-deployment';
            const providerIdentity = { providerAccountId: 'account', providerResourceId: 'project', providerEnvironment };
            const credentialPrincipal = { kind: 'account', accountId: 'owner',
                purpose: { consumer: { pluginId: pages ? cloudflare.manifest.id : 'happier.deploy.vercel',
                    localId: pages ? 'pages-observe' : 'observe' }, purpose: 'deploy.manage' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
                    accountId: 'provider-account' } } };
            f.sources(['deployment-failed', 'deployment-succeeded'].map(event => ({ ...definition(event),
                sourceConfig: { ...config, targetLinkId: pending.targetLinkId, credentialPrincipal, periodMs } })));

            const statusRequests: string[] = [];
            const trafficRequests: string[] = [];
            const http = createPluginHttpFixture({ async request(request) {
                const url = new URL(request.url);
                expect(request.method).toBe('GET');
                if (url.pathname === `/v9/projects/${providerIdentity.providerResourceId}`) {
                    trafficRequests.push(url.origin);
                    const project = { id: providerIdentity.providerResourceId, accountId: providerIdentity.providerAccountId,
                        targets: { production: { id: providerDeploymentId, aliasAssigned: true } } };
                    return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(project)) };
                }
                expect(url.pathname.endsWith(`/deployments/${providerDeploymentId}`)).toBe(true);
                statusRequests.push(url.origin);
                const ready = statusRequests.length >= 3;
                const record = pages ? { success: true, result: { id: providerDeploymentId, environment: 'production',
                    latest_stage: ready ? { name: 'deploy', status: 'success' } : { name: 'build', status: 'active' } } }
                    : { id: providerDeploymentId, projectId: providerIdentity.providerResourceId,
                        target: preview ? null : 'production', readyState: ready ? 'READY' : 'BUILDING', aliasAssigned: ready };
                return { status: 200, finalUrl: request.url, headers: {}, body: new TextEncoder().encode(JSON.stringify(record)) };
            } });
            const providerContext = { http, signal: f.context.signal, now: () => now };
            const readProvider = async (): Promise<DeploymentTargetRoleResultV1> => {
                const result = pages ? await observePagesDeployment({ providerIdentity, providerDeploymentId,
                    preparedNative: { projectName: 'project' }, providerEnvironment: { kind: 'native', selection: { kind: 'production' } } },
                providerContext) : await observeVercelDeployment({ providerIdentity, providerDeploymentId }, providerContext);
                if ('code' in result) throw new Error(result.code);
                return result;
            };
            const context = { ...f.context, services: { ...f.context.services, actions: {
                execute: async (actionId: string, input: Record<string, unknown>) => {
                    if (actionId !== 'deployments.receipts.observe') return f.execute(actionId, input);
                    expect(input).toEqual({ serverId: 'home', environmentId: pending.environmentId, deploymentId: pending.id });
                    const { state } = await readProvider();
                    // Home transport retains the transition the provider observer wrote.
                    const retained = f.rows[0];
                    f.rows[0] = createDeploymentReceiptHeaderV1({ ...retained, revision: retained.revision + 1, state,
                        settledAtMs: state === 'succeeded' ? now : undefined });
                    return { ok: true, state };
                },
            } } } as unknown as BackgroundServiceContext;

            const createSource = () => createDeploymentReceiptEventSourceAdapter(context.services.events.host, () => now);
            const active = createSource();
            await f.cycle(active, context);
            expect(statusRequests).toHaveLength(1);
            // The queued-to-running publication wakes the real source. It must
            // open the receipt without requesting the vendor ahead of its deadline.
            await f.wake(pending.environmentId, pending.id);
            await f.cycle(active, context);
            expect(statusRequests).toHaveLength(1);
            now += periodMs;
            await f.cycle(active, context);
            expect(statusRequests).toHaveLength(2);

            // A new daemon adopts retained definitions and reads pending Home
            // receipts once, then follows the exact saved provider deployment.
            now += periodMs;
            const restarted = createSource();
            await f.cycle(restarted, context);
            expect(statusRequests).toHaveLength(3);
            expect(f.rows[0]).toMatchObject({ state: 'succeeded' });

            await f.wake(pending.environmentId, pending.id);
            now += periodMs * 10;
            await f.cycle(restarted, context);
            await f.cycle(createSource(), context);
            expect(statusRequests).toEqual(Array.from({ length: 3 }, () =>
                pages ? 'https://api.cloudflare.com' : 'https://api.vercel.com'));
            expect(trafficRequests).toEqual(pages || preview ? [] : ['https://api.vercel.com']);
        },
    );
    it.each(['failed', 'succeeded'] as const)('produces exactly one generic %s Event for a Cloudflare receipt', async state => {
        const localId = state === 'failed' ? 'deployment-failed' : 'deployment-succeeded';
        const f = fixture(localId);
        f.rows.splice(0, f.rows.length, createDeploymentReceiptHeaderV1({ ...f.rows[0], state }));
        await f.cycle();
        const controller = new AbortController();
        const execute = f.context.services.actions.execute;
        const principal = { kind: 'account', accountId: 'owner',
            purpose: { consumer: { pluginId: cloudflare.manifest.id, localId: 'workers-deploy' }, purpose: 'deploy.manage' },
            target: { kind: 'account', account: { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'provider' } } };
        // Host Actions, retained Account storage and authenticated event ingress are plugin boundaries.
        const context = { ...f.context, plugin: { id: cloudflare.manifest.id, version: '0.0.0' }, signal: controller.signal,
            materialization: { ...materialization, pluginId: cloudflare.manifest.id },
            services: { ...f.context.services, storage: { account: { kv: { get: async () => null, set: async () => ({}) } } },
                actions: { execute: async (id: string, input: Record<string, unknown>) => {
                    if (id === 'automation.event.sources.list') return { kind: 'page', revision: '1', nextCursor: null,
                        definitions: (cloudflare.manifest.contributes?.events ?? []).filter(event => event.automation?.eligible).map(event => ({
                            ...definition(event.id), eventRef: { pluginId: cloudflare.manifest.id, localId: event.id },
                            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: { ...materialization, pluginId: cloudflare.manifest.id } },
                            sourceConfig: { ...config, targetLinkId: f.rows[0].targetLinkId, credentialPrincipal: principal },
                        })) };
                    if (id === 'deployments.observation.get') return { ok: true, environment: { protection: 'production' },
                        receipt: { providerDeploymentId: 'worker-build' } };
                    if (id === 'deployments.receipts.list') return { ok: true,
                        items: input.inProgressOnly ? [] : f.rows, nextCursor: null };
                    return execute(id as Parameters<typeof execute>[0], input as never);
                } } } } as unknown as BackgroundServiceContext;
        const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare });
        const running = kit.registrations().filter(registration => registration.family === 'backgroundServices')
            .map(registration => kit.registration('backgroundServices', registration.localId)!(context));
        await new Promise<void>(resolve => setImmediate(resolve));
        controller.abort();
        await Promise.all(running);
        await kit.dispose();
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions.filter(event => event.eventRef.pluginId === cloudflare.manifest.id)).toHaveLength(0);
        expect(f.admissions[0]).toMatchObject({ eventRef: { pluginId: materialization.pluginId, localId }, payload: { state } });
    });
    it.each([
        ['deployment-succeeded', 'deploy', 'succeeded'],
        ['promotion-completed', 'promote', 'succeeded'],
        ['deployment-cancelled', 'deploy', 'cancelled'],
        ['deployment-outcome-unknown', 'deploy', 'outcome_unknown'],
    ] as const)('admits %s only for its settled receipt and replays the same occurrence', async (event, operation, state) => {
        const f = fixture(event);
        f.rows.splice(1, 1);
        f.rows[0] = createDeploymentReceiptHeaderV1({ ...f.rows[0], operation, state });
        await f.cycle();
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions[0].payload).toEqual({ environmentId: 'env', deploymentId: 'failed',
            targetLinkId: f.rows[0].targetLinkId, receiptRevision: f.rows[0].revision,
            observedAt: 3, operation, state });
        expect(f.execute.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(0);
        await f.cycle(); expect(f.admissions).toHaveLength(1);
        await f.wake(); await f.cycle();
        expect(f.admissions[1].occurrenceId).toBe(f.admissions[0].occurrenceId);
        await f.cycle(createDeploymentReceiptEventSourceAdapter(f.context.services.events.host, () => 20));
        expect(f.admissions[2].occurrenceId).toBe(f.admissions[0].occurrenceId);
    });
    it('pages retained receipts, opens only failures and projects their phase without private content', async () => {
        const f = fixture(); await f.cycle();
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions[0].payload).toEqual({ environmentId: 'env', deploymentId: 'failed',
            targetLinkId: f.rows[0].targetLinkId, receiptRevision: f.rows[0].revision,
            observedAt: 3, operation: 'deploy', state: 'failed', phase: 'build', failureCode: 'build_failed' });
        expect(f.execute.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(0);
        await f.cycle(); expect(f.admissions).toHaveLength(1);
        await f.wake('other'); await f.cycle(); expect(f.admissions).toHaveLength(1);
        await f.wake(); await f.cycle();
        expect(f.admissions[1].occurrenceId).toBe(f.admissions[0].occurrenceId);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list')).toHaveLength(2);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get')).toHaveLength(2);
        await f.cycle(createDeploymentReceiptEventSourceAdapter(f.context.services.events.host, () => 20));
        expect(f.admissions[2].occurrenceId).toBe(f.admissions[0].occurrenceId);
    });
    it('holds the exact occurrence until admission settles and then lets the source go idle', async () => {
        const f = fixture(); f.safe(false); await f.cycle();
        f.safe(true); await f.cycle();
        expect(f.admissions).toHaveLength(2);
        expect(f.admissions[1].occurrenceId).toBe(f.admissions[0].occurrenceId);
        expect(f.admissions[1].observationReceivedAt).toBe(f.admissions[0].observationReceivedAt);
        expect(f.execute.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(0);
        expect(f.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get')).toHaveLength(1);
        await f.cycle(); expect(f.admissions).toHaveLength(2);
    });
    it('admits completed rollback only after successful settlement without opening private content', async () => {
        const f = fixture('rollback-completed'); await f.cycle();
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions[0].payload).toMatchObject({ deploymentId: 'rollback', operation: 'rollback', state: 'succeeded' });
        expect(f.execute.mock.calls.filter(([id]) => id === 'artifact.get')).toHaveLength(0);
    });
    it('uses the existing Environment reader to configure the exact Event source', async () => {
        const f = fixture();
        const result = await deploymentEventActions['deployment-failed/setup'].run(setupInput, f.context);
        expect(result.sourceConfig).toEqual({ ...setupInput, observingSince: 10 });
        expect(result.sourceInstanceId).toMatch(/^deployment:/);
        expect(f.execute.mock.calls).toEqual([['deployments.environments.get', { serverId: 'home', environmentId: 'env' },
            { signal: f.context.signal }]]);
    });
    it('sets up Home-wide receipt observation through the bundled daemon declaration', async () => {
        const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: {
            pluginIds: [materialization.pluginId],
            resolveCurrentMachineId: () => materialization.machineId,
            scopedActionRuntime: {
                credentials: {
                    token: `e30.${Buffer.from(JSON.stringify({ sub: 'receipt-setup-account' })).toString('base64url')}.signature`,
                    encryption: null,
                    credentialProvenance: 'stored_session',
                },
                actionsSettingsProvider: createActionSettingsProvider({ getAccountSettings: () => null, allowEnvironmentOverride: false }),
            },
        } });
        try {
            const executor = createActionExecutor({
                ...createUnavailableActionTransportDeps(),
                invokeContributedAction: createDaemonExternalActionContributedInvoker({
                    acquireRuntimeRegistryLease: () => runtime.controller.acquireRuntimeRegistry(),
                }),
            });
            const input = { v: 1, serverId: 'home' };
            const result = await executor.execute('action.invoke', {
                action: { pluginId: materialization.pluginId, localId: 'deployment-failed/setup' }, input,
            }, { surface: 'api', authority: 'present_user', actionCaller: { kind: 'host' } });
            expect(result, result.ok ? undefined : result.errorCode).toMatchObject({ ok: true, result: { v: 1, sourceContractVersion: 1,
                sourceConfig: { ...input, observingSince: expect.any(Number) } } });
            if (result.ok) expect(result.result).not.toHaveProperty('sourceConfig.environmentId');
        } finally {
            await runtime.dispose();
        }
    });
    it('wakes an all-Environment source from a committed receipt invalidation', async () => {
        const f = fixture();
        const source = { ...definition('deployment-failed'), sourceConfig: { v: 1 as const, serverId: 'home', observingSince: 2 } };
        f.sources([source]);
        f.rows[0] = { ...f.rows[0], startedAtMs: 1, settledAtMs: 1 };
        await f.cycle();
        expect(f.admissions).toHaveLength(0);
        f.rows[0] = { ...f.rows[0], settledAtMs: 3 };
        await f.wake('env', f.rows[0].id);
        await f.cycle();
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions[0]).toMatchObject({ eventRef: { localId: 'deployment-failed' },
            payload: { environmentId: 'env', deploymentId: 'failed', state: 'failed' } });
    });
    it('excludes pre-enrollment settlements and preserves settlements after setup before adoption', async () => {
        const f = fixture();
        f.rows[0] = { ...f.rows[0], startedAtMs: 1, settledAtMs: 1 };
        await f.cycle();
        expect(f.admissions).toHaveLength(0);
        f.rows[0] = { ...f.rows[0], settledAtMs: 3 };
        await f.cycle(createDeploymentReceiptEventSourceAdapter(f.context.services.events.host, () => 20));
        expect(f.admissions).toHaveLength(1);
        expect(f.admissions[0].occurredAt).toBe(3);
    });
    it('reconciles the receipt again after a receipt reader boundary failure', async () => {
        const f = fixture();
        const execute = f.context.services.actions.execute;
        let unavailable = true;
        f.context.services.actions.execute = (async (...args: Parameters<typeof execute>) => {
            if (args[0] === 'deployments.receipts.get' && unavailable) { unavailable = false; throw new Error('boundary unavailable'); }
            return execute(...args);
        }) as typeof execute;
        await f.cycle();
        expect(f.admissions).toHaveLength(0);
        await f.cycle();
        expect(f.admissions).toHaveLength(1);
    });
    it('replaces an adopted source when its configured boundary changes under the same source id', async () => {
        const f = fixture(); await f.cycle();
        f.configure({ ...config, observingSince: 4 });
        f.rows[0] = { ...f.rows[0], settledAtMs: 5 };
        await f.cycle();
        expect(f.admissions).toHaveLength(2);
        expect(f.admissions[1].occurredAt).toBe(5);
    });
    it('projects only committed receipt identities from the existing account-change push', async () => {
        const body = UpdateBodySchema.parse({ t: 'account-change', entityIds: [
            'deployment-receipt:env:failed', 'deployment-environment:env', 'unrelated',
        ] });
        if (body.t !== 'account-change') throw new Error('Expected Account change fixture');
        const resolveHome = vi.fn(async () => 'home');
        expect(await projectDeploymentReceiptInvalidationsForHost(body, resolveHome)).toEqual([{ eventId: '@happier/deployment/receipt-invalidated', scope: { kind: 'account' },
            payload: { serverId: 'home', environmentId: 'env', deploymentId: 'failed' } }]);
        expect(resolveHome).toHaveBeenCalledTimes(1);
    });
    it('does not acquire Home identity for unrelated Account invalidations', async () => {
        const resolveHome = vi.fn(async () => 'home');
        expect(await projectDeploymentReceiptInvalidationsForHost({ t: 'account-change', entityIds: ['unrelated', 'deployment-environment:env'] }, resolveHome)).toEqual([]);
        expect(resolveHome).not.toHaveBeenCalled();
    });
});

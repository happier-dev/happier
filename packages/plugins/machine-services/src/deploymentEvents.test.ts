import { expect, it, vi } from 'vitest';
import { SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext,
    type PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1, DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/plugin-sdk/events';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createDeploymentReceiptEventSourceAdapter, deploymentEventActions, deploymentEvents } from './deploymentEvents.js';
import { observeRequesterHealthActions } from './healthObserver.js';

import { PLUGIN_MANIFEST as vercel } from '../../deploy-vercel/src/manifest.js';
import { PLUGIN_MANIFEST as cloudflare } from '../../deploy-cloudflare/src/manifest.js';
import { PLUGIN_MANIFEST as railway } from '../../deploy-railway/src/manifest.js';

const pluginId = 'happier.machine.services';

it('declares distinct review titles for the setup Actions folded into platform Create', () => {
    const titles = Object.values(DEPLOYMENT_RECEIPT_EVENT_REFS_V1).map(ref => {
        const event = deploymentEvents[ref.localId]!.declaration;
        const action = deploymentEventActions[event.automation.source.setupActionRef.localId];
        expect(action?.title).toEqual({
            key: event.title.key.replace(/\.title$/u, '.setupTitle'), fallback: expect.any(String),
        });
        return action?.title.fallback;
    });
    expect(new Set(titles).size).toBe(titles.length);
});

const config = { v: 1, serverId: 'home', environmentId: 'environment-a', targetLinkId: 'target-a', observingSince: 1000,
    credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId: 'happier.platform.test', localId: 'deploy' }, purpose: 'deploy.manage' },
        target: { kind: 'account', account: { service: { pluginId: 'happier.platform.test', localId: 'account' }, accountId: 'provider' } } } } as const;
// Redacted COR4-164/receipts-1.json (#164): deploy/running revision 2 while
// continuation-provider-deployments.json is READY. Identifiers and times are fixture-local.
const receipt = { v: 1, id: 'receipt-a', environmentId: config.environmentId, targetLinkId: config.targetLinkId,
    acceptedExecution: { v: 1, controller: { machineId: 'machine-a', installationId: 'installation-a' } },
    revision: 2, operation: 'deploy', state: 'running', requestKey: 'request-a', requestedByAccountId: 'owner',
    actionOperationId: 'operation-a', contentArtifactId: 'artifact-a', contentHeaderVersion: 1, contentBodyVersion: 1,
    requestedAtMs: 1000, startedAtMs: 1001 } as const;

function fixture(periodMs?: number, eventId = 'deployment-failed', kindWide = false, targetKind = 'vercel', omitFailureSummary = false,
    investigationSource?: 'repository' | 'stored', previewChildren = false) {
    let current: Omit<typeof receipt, 'id' | 'state' | 'revision' | 'operation' | 'targetLinkId' | 'environmentId' | 'acceptedExecution' | 'requestKey'> & {
        requestKey: string;
        acceptedExecution?: typeof receipt.acceptedExecution;
        id: string;
        state: 'running' | 'running_unverified' | 'failed' | 'succeeded' | 'cancelled' | 'outcome_unknown'; revision: number; settledAtMs?: number;
        operation: 'deploy' | 'rollback' | 'promote' | 'teardown'; targetLinkId: string; environmentId: string } = { ...receipt };
    const environment: { id: string; purpose: 'standard' | 'preview'; projectSourceId: string; runtimeTargetLinkId: string; previewTemplateEnvironmentId?: string } = { id: config.environmentId, purpose: previewChildren ? 'preview' : 'standard', projectSourceId: 'source-a', runtimeTargetLinkId: config.targetLinkId as string,
        ...(previewChildren ? { previewTemplateEnvironmentId: 'preview-template' } : {}) };
    let hasReceipt = true;
    let domain = { id: 'domain-a', environmentId: config.environmentId, targetLinkId: config.targetLinkId,
        revision: 1, state: 'pending' };
    const targetLink = { id: config.targetLinkId, environmentId: config.environmentId, role: 'runtime', targetKind,
        source: targetKind === 'ownServer' ? { kind: 'host', id: 'own-server' }
            : { kind: 'plugin', contribution: { pluginId: 'happier.platform.test', localId: 'runtime' } } };
    let failNextObserve: string | null = null;
    let failNextObserveResult: Record<string, unknown> | null = null;
    let pendingNextObserve = false;
    let settleNextObserve: 'failed' | 'succeeded' | 'cancelled' | 'outcome_unknown' | null = null;
    let safe = true;
    const admissions: unknown[] = [];
    const admittedPreviewOccurrences = new Map<string, string>();
    const reads: string[] = [];
    const listeners = new Map<string, Set<(event: { payload: Record<string, unknown> }) => void | Promise<void>>>();
    const materialization = { pluginId, machineId: 'machine-a', materializationId: 'installed' };
    const definition: PluginCheckpointedEventSourceDefinitionV1 = { automationId: '11111111-1111-4111-8111-111111111111',
        triggerId: 'watch', triggerRevision: 1, sourceSelectorId: '22222222-2222-4222-8222-222222222222',
        eventRef: { pluginId, localId: eventId }, sourceInstanceId: 'deployment:source', sourceContractVersion: 1,
        sourceConfig: { ...(kindWide || previewChildren ? { v: 1, serverId: config.serverId, observingSince: 1000 } : config),
            ...(previewChildren ? { environmentId: 'preview-template', previewChildren: true } : {}),
            ...(periodMs === undefined ? {} : { periodMs }) },
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
        filter: null, maximumObservationAgeMs: null };
    const execute = vi.fn(async (id: string, input: Record<string, unknown>) => {
        if (id === 'automation.event.sources.list') return input.knownRevision === '1'
            ? { kind: 'unchanged', revision: '1' } : { kind: 'page', revision: '1', definitions: [definition], nextCursor: null };
        if (id === 'automation.event.source.status.report') return { kind: 'reported' };
        if (id === 'automation.event.admit') {
            admissions.push(input);
            if (!safe) return { results: [] };
            if (!previewChildren) return { results: [{ kind: 'skipped', reason: 'occurrenceRejected', checkpointSafe: true }] };
            const occurrenceId = String(input.occurrenceId);
            const evidence = JSON.stringify([input.occurredAt, input.payload]);
            const previous = admittedPreviewOccurrences.get(occurrenceId);
            if (previous !== undefined && previous !== evidence) {
                return { results: [{ kind: 'blocked', reason: 'occurrenceConflict', checkpointSafe: false }] };
            }
            admittedPreviewOccurrences.set(occurrenceId, evidence);
            return { results: [{ kind: previous === undefined ? 'admitted' : 'rejoined',
                runId: occurrenceId, checkpointSafe: true }] };
        }
        if (id === 'deployments.observation.get') return targetKind === 'ownServer'
            ? { ok: false, error: 'unsupported_action' }
            : { ok: true, environment, targetLink, credentialPrincipal: config.credentialPrincipal };
        if (id === 'deployments.environments.get') return { ok: true,
            environment: { ...environment, id: input.environmentId }, targetLinks: [{ ...targetLink, activeDeploymentId: current.id }] };
        if (id === 'deployments.domains.list') return { ok: true, domains: domain.state === 'absent' ? [] : [domain], nextCursor: null };
        if (id === 'deployments.environments.list' && previewChildren) return { ok: true, items: [environment],
            currentDeployments: hasReceipt ? [current] : [], runtimeTargetLinks: [{ ...targetLink, activeDeploymentId: current.id }],
            liveAddressDomains: domain.state === 'absent' ? [] : [domain], nextCursor: null, coverage: 'complete' };
        if (id === 'deployments.environments.list') return input.cursor === 'next-environment'
            ? { ok: true, items: [environment], nextCursor: null, coverage: 'complete' }
            : { ok: true, items: [{ id: 'other-environment' }], nextCursor: 'next-environment', coverage: 'complete' };
        if (id === 'deployments.receipts.list') {
            if (typeof input.environmentId !== 'string') return { ok: false, error: 'deployment_invalid' };
            if (!hasReceipt || input.environmentId !== current.environmentId) return { ok: true, items: [], nextCursor: null };
            const items = input.inProgressOnly ? current.state === 'running' ? [current] : []
                : [current, ...Array.from({ length: 2000 }, (_, index) => ({ ...receipt, id: `historical-${index}`,
                    state: 'succeeded', requestedAtMs: 1, settledAtMs: 2 }))];
            reads.push(...items.map(row => row.id));
            return { ok: true, items: input.limit === 1 ? items.slice(0, 1) : items, nextCursor: null };
        }
        if (id === 'deployments.receipts.get') {
            reads.push(String(input.deploymentId));
            return input.deploymentId === current.id ? { ok: true, deployment: current,
                ...(investigationSource ? { investigation: { source: investigationSource === 'repository'
                    ? { kind: 'repository', projectSourceId: 'repository-source', sourceRevision: 1, sha: 'a'.repeat(40) }
                    : { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` } } } : {}),
                ...(current.state === 'failed' && !omitFailureSummary ? { failureSummary: { phase: 'build', code: 'build_failed' } } : {}) }
                : { ok: false, error: 'deployment_unavailable' };
        }
        if (id === 'deployments.receipts.observe') {
            if (failNextObserveResult) {
                const failureResult = failNextObserveResult;
                failNextObserveResult = null;
                return failureResult;
            }
            if (failNextObserve) {
                const code = failNextObserve;
                failNextObserve = null;
                throw new PluginError({ code });
            }
            if (pendingNextObserve) { pendingNextObserve = false; return { ok: true, kind: 'pending', actionOperationId: 'observe-a', environmentId: config.environmentId, revision: 2 }; }
            if (settleNextObserve) { settle(settleNextObserve); settleNextObserve = null; }
            return { ok: true, environmentId: config.environmentId, deploymentId: current.id, revision: 2, deploymentRevision: current.revision, state: current.state };
        }
        throw new Error(`Unexpected Action ${id}`);
    });
    const controller = new AbortController();
    // Actions and authenticated host wake delivery are the process boundaries.
    const context = { plugin: { id: pluginId, version: '0.0.0' }, materialization, signal: controller.signal,
        contribution: { id: 'deployment-receipt-observer', qualifiedId: `${pluginId}/backgroundServices/deployment-receipt-observer` },
        surface: 'background', invokedAtMs: 1000, services: { actions: { execute }, events: { host: {
            subscribe(target: { eventId: string }, listener: (event: { payload: Record<string, unknown> }) => void | Promise<void>) {
                const selected = listeners.get(target.eventId) ?? new Set(); selected.add(listener); listeners.set(target.eventId, selected);
                return { dispose() { selected.delete(listener); } };
            },
        } } } } as unknown as BackgroundServiceContext;
    function settle(state: 'failed' | 'succeeded' | 'cancelled' | 'outcome_unknown' = 'failed') { current = { ...current, state, revision: 2, settledAtMs: 1100 }; }
    async function emit(eventId: string, payload: Record<string, unknown>) {
        await Promise.all([...listeners.get(eventId) ?? []].map(listener => listener({ payload })));
    }
    return { context, controller, definition, execute, admissions, admittedPreviewOccurrences, reads, settle, environment,
        setDomain(revision: number, state = domain.state) { domain = { ...domain, revision, state }; },
        setHasReceipt(value: boolean) { hasReceipt = value; },
        setReceipt(overrides: Partial<typeof current>) { current = { ...current, ...overrides }; },
        receiptChanged(environmentId = config.environmentId, deploymentId = current.id, completion?: Record<string, unknown>) {
            return emit('@happier/deployment/receipt-invalidated', { serverId: config.serverId, environmentId, deploymentId, completion });
        },
        async previewReceiptChanged(environmentId = config.environmentId, deploymentId = current.id) {
            await emit('@happier/account/entities-invalidated', { serverId: config.serverId,
                entityIds: [`deployment-receipt:${environmentId}:${deploymentId}:observer`] });
            await new Promise<void>(resolve => setImmediate(resolve));
        },
        reconnect() { return emit('@happier/automation/event-sources-invalidated', { reason: 'reconnect', definitionsChanged: false }); },
        settleOnNextObserve(state: 'failed' | 'succeeded' | 'cancelled' | 'outcome_unknown' = 'failed') { settleNextObserve = state; }, deferNextObserve() { pendingNextObserve = true; },
        failNextObservation(code = 'project_transport_unavailable') { failNextObserve = code; },
        failNextObservationResult(result: Record<string, unknown>) { failNextObserveResult = result; },
        setSafe(value: boolean) { safe = value; } };
}

it('only wakes receipt reconciliation on reconnect while a source is assigned', async () => {
    const h = fixture();
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200, h.context);
    const wake = vi.fn(async () => {});
    const subscription = adapter.subscribeWake!(wake);
    try {
        await h.reconnect();
        expect(wake).toHaveBeenCalledTimes(0);
        await adapter.retire!({ context: h.context, definitions: [h.definition], revision: '1', isCurrent: async () => true });
        await h.reconnect();
        expect(wake).toHaveBeenCalledTimes(1);
        await adapter.retire!({ context: h.context, definitions: [], revision: '2', isCurrent: async () => true });
        await h.reconnect();
        expect(wake).toHaveBeenCalledTimes(1);
    } finally { subscription.dispose(); }
});

it.each(['failed', 'succeeded', 'cancelled', 'outcome_unknown'] as const)(
    'delivers native deployment %s completion without a configured Event trigger', async state => {
        const h = fixture();
        const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200, h.context);
        const subscription = adapter.subscribeWake!(async () => {});
        try {
            h.settle(state);
            const localId = state === 'outcome_unknown' ? 'deployment-outcome-unknown' : `deployment-${state}`;
            expect(deploymentEvents[localId]?.declaration.automation.completionOutcome).toBe(state);
            await h.receiptChanged();
            expect(h.admissions).toHaveLength(1);
            expect(h.admissions[0]).toMatchObject({
                eventRef: { pluginId, localId: state === 'outcome_unknown' ? 'deployment-outcome-unknown' : `deployment-${state}` },
                definitions: [], occurredAt: 1100,
                subjectContexts: expect.arrayContaining([
                    { role: 'operand', subject: { kind: 'environment', serverId: config.serverId, environmentId: config.environmentId } },
                    { role: 'context', subject: { kind: 'app', serverId: config.serverId, projectSourceId: 'source-a' } },
                ]),
            });
            expect(h.reads).toEqual([receipt.id]);
            expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list')).toHaveLength(0);
        } finally { subscription.dispose(); }
    },
);

it('shares one exact receipt read without a failure summary before native completion admission settles', async () => {
    const h = fixture(undefined, 'deployment-failed', false, 'vercel', true);
    h.setReceipt({ settledAtMs: 900 });
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200, h.context);
    const running = runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.admissions).toHaveLength(0);
        let release!: () => void;
        const completionBlocked = new Promise<void>(resolve => { release = resolve; });
        const execute = h.context.services.actions.execute;
        h.context.services.actions.execute = (async (...args: Parameters<typeof execute>) => {
            if (args[0] === 'automation.event.admit'
                && Array.isArray(args[1].definitions) && args[1].definitions.length === 0) await completionBlocked;
            return await execute(...args);
        }) as typeof execute;
        const beforeInvalidation = h.execute.mock.calls.length;
        h.settle();
        const wake = h.receiptChanged();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.admissions.some(input => Array.isArray((input as { definitions?: unknown }).definitions)
            && (input as { definitions: unknown[] }).definitions.length > 0)).toBe(true);
        release();
        await wake;
        const exactReads = h.execute.mock.calls.slice(beforeInvalidation)
            .filter(([id, input]) => id === 'deployments.receipts.get' && input.deploymentId === receipt.id);
        expect(exactReads).toHaveLength(1);
        expect(h.execute.mock.calls.slice(beforeInvalidation)
            .filter(([id]) => id === 'deployments.environments.get')).toHaveLength(1);
    } finally {
        h.controller.abort();
        await running;
    }
});

it('publishes a hosted receipt wake without trying to observe it on the enrollment Machine', async () => {
    const h = fixture(1000);
    h.setReceipt({ acceptedExecution: undefined });
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    const running = runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, now: () => 1200 });
    try {
        await vi.waitFor(() => expect(h.reads).toContain(receipt.id));
        expect(h.admissions).toEqual([]);

        h.settle();
        h.setReceipt({ revision: 3 });
        await h.receiptChanged(config.environmentId, receipt.id, { state: 'failed', revision: 3, occurredAt: 1100 });
        await vi.waitFor(() => expect(h.admissions).toMatchObject([{ occurredAt: 1100,
            payload: { deploymentId: receipt.id, receiptRevision: 3, state: 'failed' } }]));
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(0);
    } finally { h.controller.abort(); await running; }
});

it('admits a successful deploy of a watched Environment in the pass of another person, reading only the changed deployment', async () => {
    const h = fixture(undefined, 'deployment-succeeded', false, 'ownServer');
    Object.assign(h.definition, { sourceInstanceId: 'deployment:other-person', sourceConfig: { v: 1, serverId: config.serverId,
        environmentId: config.environmentId, observingSince: 1000 } });
    const context = { ...h.context, surface: 'cli', materialization: undefined, chosenMachine: { machineId: 'machine-a' },
        requesterAccount: { accountId: 'guest' } } as unknown as PluginInvocationContext;
    const observe = observeRequesterHealthActions[SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1.localId]!;
    expect(await observe.run({}, context)).toEqual({ nextEligibleAt: null });
    expect(h.admissions).toEqual([]);

    h.settle('succeeded');
    h.reads.length = 0;
    await observe.run({}, context);
    expect(h.reads).toEqual([]);
    await observe.run({ deployments: [{ environmentId: config.environmentId, deploymentId: receipt.id }] }, context);
    expect(h.reads).toEqual([receipt.id]);
    expect(h.admissions).toMatchObject([{ eventRef: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded,
        definitions: [{ automationId: h.definition.automationId, triggerId: h.definition.triggerId }],
        payload: { deploymentId: receipt.id, state: 'succeeded' } }]);

    // Only this event is watched for another person.
    const change = { deployments: [{ environmentId: config.environmentId, deploymentId: receipt.id }] };
    h.definition.eventRef.localId = 'deployment-failed';
    await observe.run(change, context);
    expect(h.admissions).toHaveLength(1);
});

it('repeats the pass of another person only while the Home is temporarily unavailable and keeps the deploy it could not deliver', async () => {
    const h = fixture(undefined, 'deployment-succeeded', false, 'ownServer');
    Object.assign(h.definition, { sourceInstanceId: 'deployment:other-person', sourceConfig: { v: 1, serverId: config.serverId,
        environmentId: config.environmentId, observingSince: 1000 } });
    const context = { ...h.context, surface: 'cli', materialization: undefined, chosenMachine: { machineId: 'machine-a' },
        requesterAccount: { accountId: 'retrying-guest' } } as unknown as PluginInvocationContext;
    const observe = observeRequesterHealthActions[SAVED_HEALTH_CHECKS_OBSERVE_ACTION_REF_V1.localId]!;
    const delivered = () => h.admissions.map(input => (input as { payload: { deploymentId: string } }).payload.deploymentId);
    const execute = h.execute.getMockImplementation()!;
    let admission: 'temporarilyUnavailable' | 'noEnabledAssignment' | null = 'temporarilyUnavailable';
    let listFailure: string | null = null;
    h.execute.mockImplementation(async (id, input) => {
        // The Event executor answers a failed request to the Home with this result; it doesn't throw.
        if (id === 'automation.event.admit' && admission) return { results: [{ kind: 'blocked', reason: admission, checkpointSafe: false }] };
        if (id === 'deployments.receipts.list' && listFailure === 'deployment_unavailable') return { ok: false, error: listFailure };
        if (id === 'deployments.receipts.list' && listFailure) throw new PluginError({ code: listFailure });
        if (id === 'deployments.receipts.get' && input.deploymentId === receipt.id) return { ok: true,
            deployment: { ...receipt, state: 'succeeded', revision: 2, settledAtMs: 1100 } };
        return execute(id, input);
    });

    // The first read finds the deploy; delivering it fails, and another one follows before the retry.
    h.settle('succeeded');
    await expect(observe.run({}, context)).rejects.toMatchObject({ retryable: true });
    h.setReceipt({ id: 'receipt-b' });
    admission = null;
    await observe.run({ deployments: [{ environmentId: config.environmentId, deploymentId: 'receipt-b' }] }, context);
    expect(delivered().sort()).toEqual([receipt.id, 'receipt-b']);

    // A lasting refusal ends the pass; nothing repeats it.
    admission = 'noEnabledAssignment';
    await expect(observe.run({ deployments: [{ environmentId: config.environmentId, deploymentId: 'receipt-b' }] }, context))
        .resolves.toEqual({ nextEligibleAt: null });

    // The first read after a start: an unreachable Home is tried again, a withdrawn right is not.
    const restarted = { ...context, requesterAccount: { accountId: 'restarted-guest' } } as PluginInvocationContext;
    listFailure = 'home_unreachable';
    await expect(observe.run({}, restarted)).rejects.toMatchObject({ code: 'home_unreachable' });
    listFailure = 'deployment_unavailable';
    await expect(observe.run({}, restarted)).resolves.toEqual({ nextEligibleAt: null });
});

it('publishes a failed Event when the receipt has no failure summary', async () => {
    const h = fixture(undefined, 'deployment-failed', false, 'vercel', true); h.settle();
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    const source = adapter.decode(h.definition)!;
    const result = await adapter.observe({ context: h.context, definition: h.definition, source });
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({ payload: { state: 'failed', phase: null, failureCode: null } });
});

it.each(['repository', 'stored', undefined] as const)(
    'retains the owning Environment Source without opening successful receipt investigation (%s)', async investigationSource => {
    const h = fixture(undefined, 'deployment-succeeded', false, 'ownServer', false, investigationSource); h.settle('succeeded');
    const running = runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200), now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.admissions).toHaveLength(1);
        expect(h.admissions[0]).toMatchObject({ subjectContexts: expect.arrayContaining([
            { role: 'context', subject: { kind: 'app', serverId: config.serverId, projectSourceId: 'source-a' } },
        ]) });
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.get')).toHaveLength(0);
    } finally { h.controller.abort(); await running; }
});

it('replays retained receipts by visible Environment and follows addressed remote receipts', async () => {
    const h = fixture(undefined, 'deployment-failed', true); h.settle();
    const setup = await deploymentEventActions['deployment-failed/setup']!.run({ v: 1, serverId: config.serverId }, h.context);
    expect(setup.sourceConfig).toEqual({ v: 1, serverId: config.serverId, observingSince: 1000 });
    expect(h.execute).not.toHaveBeenCalled();
    const running = runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200), now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.admissions).toHaveLength(1);
        expect(h.admissions[0]).toMatchObject({ subjectContexts: [
            { role: 'operand', subject: { kind: 'environment', serverId: config.serverId, environmentId: config.environmentId } },
            { role: 'context', subject: { kind: 'app', serverId: config.serverId, projectSourceId: 'source-a' } },
            { role: 'context', subject: { kind: 'machine', serverId: config.serverId, machineId: 'machine-a' } },
        ] });
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.environments.get')).toHaveLength(0);
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list').map(([, input]) => input)).toEqual([
            { serverId: config.serverId, environmentId: 'other-environment' },
            { serverId: config.serverId, environmentId: config.environmentId },
        ]);
        h.setReceipt({ id: 'receipt-remote', environmentId: 'remote-environment' });
        h.reads.length = 0;
        await h.receiptChanged('remote-environment');
        expect(new Set(h.reads)).toEqual(new Set(['receipt-remote']));
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.environments.get').map(([, input]) => input)).toEqual([
            { serverId: config.serverId, environmentId: 'remote-environment' },
        ]);
        expect(h.admissions).toHaveLength(2);
        expect(h.admissions[1]).toMatchObject({ subjectContexts: expect.arrayContaining([
            { role: 'operand', subject: { kind: 'environment', serverId: config.serverId, environmentId: 'remote-environment' } },
        ]) });
    } finally { h.controller.abort(); await running; }
});

it.each(['credential_scope_denied', 'invalid_envelope', 'machine_offline', 'project_transport_unavailable'] as const)(
    'parks %s without idle requests and observes again on a recovery event', async code => {
        const periodMs = 1000;
        const h = fixture(periodMs);
        const transient = code === 'machine_offline' || code === 'project_transport_unavailable';
        h.failNextObservation(code);
        let time = 1200;
        const sleep = vi.fn(async (delay: number) => { time += delay; h.settleOnNextObserve('succeeded'); });
        const requests = () => h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe');
        const running = runCheckpointedPluginEventObserverV1({ context: h.context,
            source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time), now: () => time, sleep });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(requests()).toHaveLength(1);
            time += 60_000;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(requests()).toHaveLength(1);
            expect(sleep).not.toHaveBeenCalled();
            expect(h.execute.mock.calls).toContainEqual(['automation.event.source.status.report',
                expect.objectContaining({ state: 'attention', code, nextRetryAt: null }), expect.anything()]);
            h.settleOnNextObserve('succeeded');
            await h.receiptChanged();
            expect(requests()).toHaveLength(transient ? 2 : 1);
            await h.reconnect();
            expect(requests()).toHaveLength(2);
        } finally { h.controller.abort(); await running; }
    },
);

it.each(['running', 'pending'] as const)('settles a %s observation on the saved period, then does zero idle work', async outcome => {
    const periodMs = 7300;
    const h = fixture(periodMs);
    if (outcome === 'pending') h.deferNextObserve();
    let time = 1200;
    const sleep = vi.fn(async (delay: number) => {
        expect(delay).toBe(periodMs); time += delay; h.settleOnNextObserve(); h.reads.length = 0;
    });
    const running = runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time), now: () => time, sleep });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(sleep).toHaveBeenCalledOnce();
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(2);
        expect(h.admissions).toHaveLength(1);
        expect(h.admissions[0]).toMatchObject({ payload: { state: 'failed', phase: 'build', failureCode: 'build_failed' } });
        expect(h.reads).toEqual(['receipt-a']);
        const idleCalls = h.execute.mock.calls.length;
        time += periodMs * 10;
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.execute).toHaveBeenCalledTimes(idleCalls);
        expect(sleep).toHaveBeenCalledOnce();
    } finally { h.controller.abort(); await running; }
});

it('exposes absent pending cadence after one finite observation', async () => {
    const h = fixture();
    await runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host), mode: 'once' });
    expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(1);
    expect(h.execute.mock.calls).toContainEqual(['automation.event.source.status.report',
        expect.objectContaining({ state: 'attention', code: 'sourceContractIncompatible', nextRetryAt: null }), expect.anything()]);
});

it('retries an unavailable incremental observation on an addressed Receipt wake without rescanning history', async () => {
    const periodMs = 7300;
    const h = fixture(periodMs);
    let time = 1200;
    const sleep = vi.fn(async (delay: number) => {
        expect(delay).toBe(periodMs); time += delay;
        h.failNextObservation(); h.reads.length = 0;
    });
    const running = runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time), now: () => time, sleep });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(sleep).toHaveBeenCalledOnce();
        expect(h.reads).toEqual([]);
        h.settleOnNextObserve();
        await h.receiptChanged();
        expect(h.reads).toEqual(['receipt-a', 'receipt-a']);
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.list')).toHaveLength(1);
        expect(h.admissions).toHaveLength(1);
    } finally { h.controller.abort(); await running; }
});

it('reads addressed changes only and replays retained receipts on reconnect', async () => {
    const h = fixture(); h.settle();
    const running = runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200), now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.admissions).toHaveLength(1); h.reads.length = 0;
        await h.receiptChanged('another-environment'); expect(h.reads).toEqual([]);
        await h.receiptChanged(); expect(h.reads).toEqual(['receipt-a']);
        h.reads.length = 0;
        await h.reconnect(); expect(h.reads).toContain('historical-1999');
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toEqual([]);
    } finally { h.controller.abort(); await running; }
});

it('sets up a targeted native receipt source without acquiring a provider observation', async () => {
    const h = fixture(undefined, 'deployment-failed', false, 'ownServer');
    const result = await deploymentEventActions['deployment-failed/setup']!.run({ v: 1, serverId: config.serverId,
        environmentId: config.environmentId, targetLinkId: config.targetLinkId }, h.context);
    expect(result.sourceConfig).toEqual({ v: 1, serverId: config.serverId, environmentId: config.environmentId,
        targetLinkId: config.targetLinkId, observingSince: 1000 });
    expect(h.execute.mock.calls.map(([id]) => id)).toEqual(['deployments.environments.get']);
    h.definition.sourceConfig = result.sourceConfig;
    await runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host), mode: 'once' });
    expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toEqual([]);
    expect(h.execute.mock.calls).toContainEqual(['automation.event.source.status.report',
        expect.objectContaining({ state: 'observing', code: 'none', nextRetryAt: null }), expect.anything()]);
});

it('captures the exact current plugin runtime principal and chosen period at targeted setup', async () => {
    const h = fixture();
    const setup = deploymentEventActions['deployment-failed/setup']!;
    const result = await setup.run({ v: 1, serverId: config.serverId, environmentId: config.environmentId,
        targetLinkId: config.targetLinkId, periodMs: 7300 }, h.context);
    expect(result).toMatchObject({ sourceConfig: { ...config, periodMs: 7300 } });
    expect(h.execute.mock.calls.map(([id]) => id)).toEqual(['deployments.environments.get', 'deployments.observation.get']);
    const execute = h.execute.getMockImplementation()!;
    h.execute.mockImplementation((id, input) => id === 'deployments.observation.get'
        ? Promise.resolve({ ok: false, error: 'credential_scope_denied' })
        : execute(id, input));
    await expect(setup.run({ v: 1, serverId: config.serverId, environmentId: config.environmentId,
        targetLinkId: config.targetLinkId }, h.context)).rejects.toMatchObject({ code: 'credential_scope_denied' });
    h.environment.runtimeTargetLinkId = 'replacement-target';
    await expect(setup.run({ v: 1, serverId: config.serverId, environmentId: config.environmentId,
        targetLinkId: config.targetLinkId }, h.context)).rejects.toMatchObject({ code: 'deployment_target_unavailable' });
});

it('preserves Environment-wide setup and separates the targeted source identity', async () => {
    const h = fixture();
    const setup = deploymentEventActions['deployment-failed/setup']!;
    const environment = await setup.run({ v: 1, serverId: config.serverId, environmentId: config.environmentId }, h.context);
    const targeted = await setup.run({ v: 1, serverId: config.serverId, environmentId: config.environmentId,
        targetLinkId: config.targetLinkId }, h.context);
    expect(environment.sourceConfig).toEqual({ v: 1, serverId: config.serverId, environmentId: config.environmentId, observingSince: 1000 });
    expect(environment.sourceInstanceId).not.toBe(targeted.sourceInstanceId);
    expect(h.execute.mock.calls.map(([id]) => id)).toEqual(['deployments.environments.get',
        'deployments.environments.get', 'deployments.observation.get']);
});

it.each([{ targetLinkId: 'another-target', operation: 'deploy' }, { targetLinkId: config.targetLinkId, operation: 'teardown' }] as const)(
    'ignores $operation receipts for $targetLinkId at the targeted producer', async overrides => {
        const h = fixture(7300); h.setReceipt(overrides);
        await runCheckpointedPluginEventObserverV1({ context: h.context,
            source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host), mode: 'once' });
        expect(h.admissions).toEqual([]);
        expect(h.execute.mock.calls.some(([id]) => id === 'deployments.receipts.observe')).toBe(false);
        h.settle();
        await runCheckpointedPluginEventObserverV1({ context: h.context,
            source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host), mode: 'once' });
        expect(h.admissions).toEqual([]);
    });

it.each(['deploy', 'rollback', 'promote', 'teardown'] as const)('emits the generic succeeded Event for non-teardown %s receipts', async operation => {
    const h = fixture(7300, 'deployment-succeeded');
    h.setReceipt({ state: 'succeeded', operation, settledAtMs: 1100 });
    await runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200), mode: 'once', now: () => 1200 });
    expect(h.admissions).toHaveLength(operation === 'teardown' ? 0 : 1);
    if (operation !== 'teardown') expect(h.admissions[0]).toMatchObject({ eventRef: { pluginId, localId: 'deployment-succeeded' },
        payload: { operation, state: 'succeeded' } });
    expect(h.execute.mock.calls.some(([id]) => id === 'deployments.receipts.observe')).toBe(false);
});

it('emits one succeeded Event for a deploy without health checks, but none when a platform only acknowledged a Home-run deploy', async () => {
    const h = fixture(undefined, 'deployment-succeeded', false, 'ownServer');
    h.setReceipt({ state: 'running_unverified', settledAtMs: 1100 });
    const source = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    await runCheckpointedPluginEventObserverV1({ context: h.context, source, mode: 'once', now: () => 1200 });
    expect(h.admissions).toHaveLength(1);
    expect(h.admissions[0]).toMatchObject({ eventRef: { pluginId, localId: 'deployment-succeeded' },
        payload: { operation: 'deploy', state: 'succeeded' } });

    // Without a deploying computer, unverified means the Home never confirmed that this version took traffic.
    const hosted = fixture(undefined, 'deployment-succeeded');
    hosted.setReceipt({ state: 'running_unverified', settledAtMs: 1100, acceptedExecution: undefined });
    await runCheckpointedPluginEventObserverV1({ context: hosted.context,
        source: createDeploymentReceiptEventSourceAdapter(hosted.context.services.events.host, () => 1200), mode: 'once', now: () => 1200 });
    expect(hosted.admissions).toEqual([]);
});

// Provider declarations flow into enrollment's existing periodMs; the runner owns the only clock.
it.each([vercel, cloudflare, railway].flatMap(manifest => (manifest.contributes.deploymentTargets ?? []).flatMap(target =>
    (['failed', 'succeeded', 'cancelled', 'outcome_unknown'] as const).map(terminal => ({ target, terminal })))))(
    'observes demanded $target.targetKind until $terminal, then has zero scheduled work', async ({ target, terminal }) => {
        const periodMs = Reflect.get(target, 'statusIntervalMs') as number | undefined;
        const h = fixture(periodMs);
        let time = 1200;
        const sleep = vi.fn(async (delay: number) => {
            expect(delay).toBe(periodMs);
            time += delay;
            if (sleep.mock.calls.length === 2) h.settleOnNextObserve(terminal);
        });
        const running = runCheckpointedPluginEventObserverV1({ context: h.context,
            source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time), now: () => time, sleep });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(3);
            expect(sleep).toHaveBeenCalledTimes(2);
            const calls = h.execute.mock.calls.length;
            time += 100000;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(h.execute).toHaveBeenCalledTimes(calls);
        } finally { h.controller.abort(); await running; }
    });

it('does not observe already settled receipts or their historical siblings', async () => {
    const h = fixture(1000); h.settle();
    const sleep = vi.fn();
    const running = runCheckpointedPluginEventObserverV1({ context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host), sleep });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(0);
        expect(sleep).not.toHaveBeenCalled();
    } finally { h.controller.abort(); await running; }
});

it('decodes a declared receipt source and refuses an unregistered restore source', () => {
    const h = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId);
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host);
    expect(adapter.decode(h.definition)).toMatchObject({ serverId: config.serverId, environmentId: config.environmentId });
    expect(adapter.decode({ ...h.definition,
        eventRef: { ...h.definition.eventRef, localId: 'backup-restore-settled' },
    })).toBeNull();
});

it('admits the first pending preview from the committed receipt wake before Account feed catch-up', async () => {
    const h = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, false, 'ownServer', false, undefined, true);
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    h.setHasReceipt(false);
    const running = runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(h.admissions).toHaveLength(0);
        h.setHasReceipt(true);
        await h.receiptChanged();
        expect(h.admittedPreviewOccurrences.size).toBe(1);
        h.setDomain(2, 'active');
        h.settle('succeeded');
        await h.previewReceiptChanged();
        expect(h.admittedPreviewOccurrences.size).toBe(2);
    } finally {
        h.controller.abort();
        await running;
    }
});

it.each(['succeeded', 'running_unverified'] as const)('adopts 2 and 20 previews deployed as %s with the same Home reads', async state => {
    const readsFor = async (count: number) => {
        const h = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, false, 'ownServer', false, undefined, true);
        const ids = Array.from({ length: count }, (_, index) => `preview-${index}`);
        const execute = h.context.services.actions.execute;
        h.context.services.actions.execute = (async (...args: Parameters<typeof execute>) => {
            const result = await execute(...args);
            if (args[0] !== 'deployments.environments.list') return result;
            // One Home page carries each child's latest receipt, serving link and live Domains.
            return { ok: true, coverage: 'complete', nextCursor: null,
                items: ids.map(id => ({ ...h.environment, id, runtimeTargetLinkId: `link-${id}` })),
                currentDeployments: ids.map(id => ({ ...receipt, id: `receipt-${id}`, environmentId: id,
                    targetLinkId: `link-${id}`, state, settledAtMs: 1100 })),
                // The last child is still serving an earlier receipt.
                runtimeTargetLinks: ids.map((id, index) => ({ id: `link-${id}`, environmentId: id, role: 'runtime', targetKind: 'ownServer',
                    source: { kind: 'host', id: 'own-server' },
                    activeDeploymentId: index === count - 1 ? 'earlier' : `receipt-${id}` })),
                liveAddressDomains: ids.map(id => ({ id: `domain-${id}`, environmentId: id, targetLinkId: `link-${id}`,
                    revision: 1, state: 'active' })) };
        }) as typeof execute;
        const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
        await runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, mode: 'once', now: () => 1200 });
        expect(h.admissions).toHaveLength(count - 1);
        return h.execute.mock.calls.map(([id]) => id).filter(id => id.startsWith('deployments.'));
    };
    const two = await readsFor(2);
    expect(two).toEqual(['deployments.environments.get', 'deployments.environments.list']);
    expect(await readsFor(20)).toEqual(two);
});

it('keeps standard companion receipts out of preview status on adoption and teardown wakes', async () => {
    const h = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, false, 'ownServer', false, undefined, true);
    h.environment.purpose = 'standard';
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    const running = runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect.soft(h.admissions).toHaveLength(0);
        h.setReceipt({ id: 'companion-teardown', operation: 'teardown', state: 'succeeded', settledAtMs: 1150 });
        await h.previewReceiptChanged();
        expect(h.admissions).toHaveLength(0);
    } finally {
        h.controller.abort();
        await running;
    }
});

it('wakes for the preview application and skips the database provision receipt', async () => {
    const h = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, false, 'ownServer', false, undefined, true);
    h.setReceipt({ requestKey: 'preview-42-provision-ownServer' });
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    const running = runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, now: () => 1200 });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect.soft(h.admittedPreviewOccurrences.size).toBe(0);
        h.setReceipt({ state: 'succeeded', revision: 3, settledAtMs: 1100 });
        await h.previewReceiptChanged();
        expect.soft(h.admittedPreviewOccurrences.size).toBe(0);
        h.setReceipt({ id: 'preview-app', requestKey: 'preview-42-app', revision: 1 });
        h.setDomain(2, 'active');
        await h.previewReceiptChanged();
        expect(h.admittedPreviewOccurrences.size).toBe(1);
    } finally { h.controller.abort(); await running; }
});

it.each(['absent', 'failed', 'pending'] as const)('admits one preview occurrence per milestone when the domain is %s', async initialDomain => {
    const h = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, false, 'ownServer', false, undefined, true);
    const adapter = createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => 1200);
    expect(adapter.decode(h.definition)).toMatchObject({ previewChildren: true });
    const running = runCheckpointedPluginEventObserverV1({ context: h.context, source: adapter, now: () => 1200 });
    const distinctOccurrences = () => h.admittedPreviewOccurrences.size;
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(distinctOccurrences()).toBe(1);
        for (let revision = 3; revision <= 8; revision++) {
            h.setReceipt({ revision });
            h.setDomain(revision);
            await h.previewReceiptChanged();
        }
        h.setDomain(9, initialDomain);
        h.setReceipt({ state: 'succeeded', revision: 9, settledAtMs: 1100 });
        await h.previewReceiptChanged();
        const beforeReady = initialDomain === 'pending' ? 1 : 2;
        expect.soft(distinctOccurrences()).toBe(beforeReady);
        h.setDomain(10, 'active');
        await h.previewReceiptChanged();
        h.setDomain(11, 'active');
        await h.previewReceiptChanged();
        expect.soft(distinctOccurrences()).toBe(beforeReady + 1);

        h.setReceipt({ id: 'teardown', operation: 'teardown', state: 'running', revision: 1, settledAtMs: undefined });
        await h.previewReceiptChanged();
        h.setDomain(12, 'removed');
        h.setReceipt({ revision: 2 });
        await h.previewReceiptChanged();
        expect.soft(distinctOccurrences()).toBe(beforeReady + 1);
        h.setReceipt({ state: 'succeeded', revision: 3, settledAtMs: 1150 });
        await h.previewReceiptChanged();
        expect(distinctOccurrences()).toBe(beforeReady + 2);
    } finally { h.controller.abort(); await running; }
});

it.each(['failed', 'succeeded', 'cancelled', 'outcome_unknown'] as const)(
    'carries receipt approvalProfileId into native %s completion subjectContexts and omits when absent', async state => {
        const withProfile = fixture();
        const adapterWith = createDeploymentReceiptEventSourceAdapter(withProfile.context.services.events.host, () => 1200, withProfile.context);
        const subWith = adapterWith.subscribeWake!(async () => {});
        try {
            withProfile.setReceipt({ approvalProfileId: 'profile-a' } as Partial<typeof receipt>);
            withProfile.settle(state);
            await withProfile.receiptChanged();
            expect(withProfile.admissions).toHaveLength(1);
            expect(withProfile.admissions[0]).toMatchObject({
                definitions: [],
                subjectContexts: expect.arrayContaining([
                    { role: 'operand', subject: { kind: 'environment', serverId: config.serverId, environmentId: config.environmentId } },
                    { role: 'context', subject: { kind: 'app', serverId: config.serverId, projectSourceId: 'source-a' } },
                    { role: 'context', subject: { kind: 'machine', serverId: config.serverId, machineId: 'machine-a' } },
                    { role: 'context', subject: { kind: 'approvalProfile', serverId: config.serverId, profileId: 'profile-a' } },
                ]),
            });
        } finally { subWith.dispose(); }

        const withoutProfile = fixture();
        const adapterWithout = createDeploymentReceiptEventSourceAdapter(withoutProfile.context.services.events.host, () => 1200, withoutProfile.context);
        const subWithout = adapterWithout.subscribeWake!(async () => {});
        try {
            withoutProfile.settle(state);
            await withoutProfile.receiptChanged();
            expect(withoutProfile.admissions).toHaveLength(1);
            const contexts = (withoutProfile.admissions[0] as { subjectContexts?: Array<{ subject: { kind: string } }> }).subjectContexts ?? [];
            expect(contexts.some(entry => entry.subject.kind === 'approvalProfile')).toBe(false);
        } finally { subWithout.dispose(); }
    },
);

it('memoizes deployments.domains.list per environment within one observe pass across multiple pending receipts', async () => {
    const f = fixture(undefined, DEPLOYMENT_RECEIPT_CHANGED_EVENT_REF_V1.localId, true);
    let domainsListCalls = 0;
    const baseExecute = f.context.services.actions.execute;
    f.context.services.actions.execute = (async (id: string, input: Record<string, unknown>, options?: unknown) => {
        if (id === 'deployments.domains.list') domainsListCalls += 1;
        if (id === 'deployments.receipts.get') {
            return {
                ok: true,
                deployment: { ...receipt, id: String(input.deploymentId), state: 'succeeded', settledAtMs: 1200 },
            };
        }
        return baseExecute(id as never, input as never, options as never);
    }) as typeof f.context.services.actions.execute;
    const adapter = createDeploymentReceiptEventSourceAdapter(f.context.services.events.host, () => 1200, f.context);
    const source = adapter.decode(f.definition)!;
    const sub = adapter.subscribeWake!(async () => {});
    try {
        const first = await adapter.observe({
            context: f.context,
            definition: f.definition,
            source,
        });
        await adapter.save!({ context: f.context, definition: f.definition, source, checkpoint: first.checkpoint! });
        domainsListCalls = 0;
        // Trigger two different receipts in the same environment before the next observe() pass
        await f.receiptChanged(config.environmentId, 'receipt-1');
        await f.receiptChanged(config.environmentId, 'receipt-2');
        const second = await adapter.observe({
            context: f.context,
            definition: f.definition,
            source,
        });
        expect(second.observations).toHaveLength(2);
        expect(domainsListCalls).toBe(1);
    } finally { sub.dispose(); }
});

it.each(['succeeded', 'cancelled', 'outcome_unknown'] as const)(
    'reads the receipt once at observation admission when a scheduled poll settles as %s', async terminalState => {
        const periodMs = 7300;
        const h = fixture(periodMs);
        let time = 1200;
        const sleep = vi.fn(async (delay: number) => {
            expect(delay).toBe(periodMs);
            time += delay;
            h.settleOnNextObserve(terminalState);
            h.reads.length = 0;
        });
        const running = runCheckpointedPluginEventObserverV1({
            context: h.context,
            source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time),
            now: () => time,
            sleep,
        });
        try {
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(sleep).toHaveBeenCalledOnce();
            expect(h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe')).toHaveLength(2);
            expect(h.admissions).toHaveLength(0);
            // The observe Action owns the current receipt lookup. A timer-only wake needs no separate receipt read.
            expect(h.reads).toEqual([]);
            const idleCalls = h.execute.mock.calls.length;
            time += periodMs * 10;
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(h.execute).toHaveBeenCalledTimes(idleCalls);
        } finally { h.controller.abort(); await running; }
    },
);

it.each([
    {
        label: 'http 503 failureCause',
        failure: { ok: false, error: 'broker_operation_unavailable', errorCode: 'broker_operation_unavailable', failureCause: { kind: 'http', httpStatus: 503 } },
        expectedCode: 'broker_operation_unavailable',
    },
    {
        label: 'http 408 failureCause without retryable bit',
        failure: { ok: false, error: 'provider_request_failed', errorCode: 'provider_request_failed', failureCause: { kind: 'http', httpStatus: 408 } },
        expectedCode: 'provider_request_failed',
    },
    {
        label: 'target_unavailable machine_offline details',
        failure: { ok: false, error: 'target_unavailable', details: { reason: 'machine_offline' } },
        expectedCode: 'target_unavailable',
    },
    {
        label: 'PluginErrorData retryable details',
        failure: { ok: false, error: 'provider_status_unavailable', errorCode: 'provider_status_unavailable', details: { name: 'PluginError', code: 'provider_status_unavailable', retryable: true } },
        expectedCode: 'provider_status_unavailable',
    },
    {
        label: 'top-level retryable flag',
        failure: { ok: false, error: 'provider_rate_limited', retryable: true },
        expectedCode: 'provider_rate_limited',
    },
])('preserves typed retryable observe failure ($label) and discovers eventual success on the next wake without redeploying', async ({ failure, expectedCode }) => {
    const periodMs = 1000;
    const h = fixture(periodMs);
    h.failNextObservationResult(failure);
    let time = 1200;
    const sleep = vi.fn(async (delay: number) => { time += delay; });
    const observeCalls = () => h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe');
    const deployCalls = () => h.execute.mock.calls.filter(([id]) => id === 'deployments.deploy');
    const running = runCheckpointedPluginEventObserverV1({
        context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time, h.context),
        now: () => time,
        sleep,
    });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(observeCalls()).toHaveLength(1);
        expect(deployCalls()).toHaveLength(0);
        // Parked with attention status and zero idle retries.
        time += 60_000;
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(observeCalls()).toHaveLength(1);
        expect(sleep).not.toHaveBeenCalled();
        expect(h.execute.mock.calls).toContainEqual([
            'automation.event.source.status.report',
            expect.objectContaining({ state: 'attention', code: expectedCode, nextRetryAt: null }),
            expect.anything(),
        ]);

        // Next addressed wake at the same receipt revision re-observes and discovers eventual success.
        h.settleOnNextObserve('succeeded');
        await h.receiptChanged();
        expect(observeCalls()).toHaveLength(2);
        expect(deployCalls()).toHaveLength(0);
        expect(h.execute.mock.calls).toContainEqual([
            'automation.event.source.status.report',
            expect.objectContaining({ state: 'observing', code: 'none', nextRetryAt: null }),
            expect.anything(),
        ]);
        // Receipt settled as succeeded and native completion delivers deployment-succeeded.
        await h.receiptChanged();
        expect(h.admissions).toContainEqual(expect.objectContaining({
            eventRef: { pluginId, localId: 'deployment-succeeded' },
            payload: expect.objectContaining({ deploymentId: receipt.id, state: 'succeeded' }),
        }));
        expect(deployCalls()).toHaveLength(0);
    } finally {
        h.controller.abort();
        await running;
    }
});

it('suppresses same-revision wake retries for a terminal provider HTTP 403 observe failure without a retryable bit', async () => {
    const periodMs = 1000;
    const h = fixture(periodMs);
    h.failNextObservationResult({
        ok: false,
        error: 'deployment_access_denied',
        errorCode: 'deployment_access_denied',
        failureCause: { kind: 'http', httpStatus: 403 },
    });
    let time = 1200;
    const sleep = vi.fn(async (delay: number) => { time += delay; });
    const observeCalls = () => h.execute.mock.calls.filter(([id]) => id === 'deployments.receipts.observe');
    const running = runCheckpointedPluginEventObserverV1({
        context: h.context,
        source: createDeploymentReceiptEventSourceAdapter(h.context.services.events.host, () => time, h.context),
        now: () => time,
        sleep,
    });
    try {
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(observeCalls()).toHaveLength(1);
        expect(sleep).not.toHaveBeenCalled();
        expect(h.execute.mock.calls).toContainEqual([
            'automation.event.source.status.report',
            expect.objectContaining({ state: 'attention', code: 'deployment_access_denied', nextRetryAt: null }),
            expect.anything(),
        ]);

        // Same-revision wake does not retry a terminal observation failure.
        h.settleOnNextObserve('succeeded');
        await h.receiptChanged();
        expect(observeCalls()).toHaveLength(1);
        expect(h.admissions).toHaveLength(0);

        // A reconnect still clears parked failures and re-observes.
        await h.reconnect();
        expect(observeCalls()).toHaveLength(2);
    } finally {
        h.controller.abort();
        await running;
    }
});

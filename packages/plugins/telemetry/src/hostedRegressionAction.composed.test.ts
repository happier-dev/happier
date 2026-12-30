import {
    databaseActionLocalIdV1, TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import { parseQualifiedPluginActionId } from '@happier-dev/plugin-sdk/actions';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
    DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1, DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentEnvironmentGetResultV1Schema, DeploymentReceiptGetResultV1Schema,
    DeploymentTargetLinkHeaderV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1,
} from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { expect, it, vi } from 'vitest';

import { activate as activateAccount } from './exceptions/accountRuntime.js';
import { activate, PLUGIN_MANIFEST } from './manifest.js';

it('compares the same Hosted release for an App and an Agent Session without a Collector', async () => {
    const address = { serverId: 'home', environmentId: 'env-hosted' };
    const sourceId = 'application-source';
    const targetLinkId = 'runtime-target';
    const requesterId = 'team-member';
    const environment = createDeploymentEnvironmentHeaderV1({
        id: address.environmentId, serverId: address.serverId, projectSourceId: sourceId,
        owner: { kind: 'team', teamId: 'team' }, controllerMachineId: null,
        telemetryMachineId: null, telemetryPlacement: 'hosted', runtimeTargetLinkId: targetLinkId,
    });
    const runtimeTarget = DeploymentTargetLinkHeaderV1Schema.parse({
        v: 1, id: targetLinkId, environmentId: environment.id, revision: 1,
        role: 'runtime', source: { kind: 'host', id: 'own-server' }, targetKind: 'ownServer', state: 'deployed',
        machines: ['runtime-machine'], members: [{ machineId: 'runtime-machine', installationId: 'runtime-install', state: 'active' }],
        activeDeploymentId: 'serving', createdByAccountId: requesterId, createdAtMs: 100, updatedAtMs: 2600,
        contentArtifactId: 'artifact-runtime', contentHeaderVersion: 1, contentBodyVersion: 1,
    });
    const items = [
        { id: 'later-but-not-serving', at: 3000 }, { id: 'serving', at: 2600 },
        { id: 'same-release', at: 2000 }, { id: 'previous-release', at: 500 },
    ].map(({ id, at }) => createDeploymentReceiptHeaderV1({
        id, environmentId: environment.id, targetLinkId, requestedAtMs: at - 2, startedAtMs: at - 1, settledAtMs: at,
    }));
    const windows: unknown[] = [];
    const analyticsReads: { operation: unknown; since: number; offset: number }[] = [];
    let eventCase: 'short' | 'demoted' | 'gone' | 'failed-page' | 'empty-page' | 'refused' = 'short';
    const readReceipts: string[] = [];
    let serving: 'active' | 'idle' | 'unassigned' | 'missing' = 'active';
    // The testkit supplies the registered Action and real comparison. The port
    // represents results from Home's authenticated typed child Actions.
    function actionsFor(accountId: string): ActionsService {
        const execute = async (id: string, value: Record<string, unknown>) => {
            if (id === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
                expect(value).toEqual(value.includeTelemetryFunnel ? { ...address, includeTelemetryFunnel: true } : address);
                const header = serving === 'unassigned'
                    ? createDeploymentEnvironmentHeaderV1({ ...environment, runtimeTargetLinkId: undefined }) : environment;
                const targetLinks = serving === 'active' ? [runtimeTarget] : serving === 'idle'
                    ? [DeploymentTargetLinkHeaderV1Schema.parse({ ...runtimeTarget, activeDeploymentId: undefined })] : [];
                return accountId === requesterId
                    ? DeploymentEnvironmentGetResultV1Schema.parse({ ok: true, environment: header, targetLinks })
                    : DeploymentEnvironmentGetResultV1Schema.parse({ ok: false, error: 'deployment_access_denied' });
            }
            expect(accountId, 'a refusal must settle before history or telemetry reads').toBe(requesterId);
            if (id === DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1) return { ok: true, items, nextCursor: null };
            if (id === DEPLOYMENT_RECEIPT_GET_ACTION_ID_V1) {
                const deployment = items.find(receipt => receipt.id === value.deploymentId);
                if (!deployment) throw new Error('Unexpected receipt');
                readReceipts.push(deployment.id);
                const sha = (deployment.id === 'previous-release' ? 'a' : 'b').repeat(40);
                return DeploymentReceiptGetResultV1Schema.parse({ ok: true, deployment, investigation: {
                    source: { kind: 'repository', projectSourceId: sourceId, sourceRevision: 1, sha },
                    sourceLabel: { kind: 'repository', sha },
                } });
            }
            if (id === DEPLOYMENT_ENVIRONMENT_ANALYTICS_QUERY_ACTION_ID_V1) {
                const selection = value.input as { since: number; limit: number; offset?: number };
                const { since, limit, offset = 0 } = selection;
                analyticsReads.push({ operation: value.operation, since, offset });
                const before = since === 999;
                const row = (key: string, events: number) => ({ key, events, uniqueActors: events });
                const ranked = Array.from({ length: 20 }, (_, index) => row(`event-${index}`, before ? 1 : 25));
                const rows = eventCase === 'short'
                    ? before ? [row('$pageview', 100), row('sign_up', 50)]
                        : [row('$pageview', 175), row('sign_up', 18), row('new_event', 1)]
                    : before ? [row('$pageview', 100), row('sign_up', 50), ...ranked]
                        : [row('$pageview', 175), ...ranked, ...(eventCase === 'demoted' ? [row('sign_up', 18)] : [])];
                const page = { rows: rows.slice(offset, offset + limit), hasMore: offset + limit < rows.length };
                const trend = { totalEvents: eventCase === 'short' ? before ? 2 : 5
                    : rows.reduce((total, entry) => total + entry.events, 0), uniqueActors: 1, buckets: [] };
                if (value.operation === 'breakdown') {
                    expect(value.input).toMatchObject({ dimension: { kind: 'event' }, filters: [{ kind: 'service', value: 'checkout' }] });
                    if (!before && offset > 0) {
                        if (eventCase === 'failed-page') throw Object.assign(new Error('Analytics read failed'), { code: 'analytics_unavailable' });
                        if (eventCase === 'empty-page') return { ok: true, result: { rows: [], hasMore: true } };
                    }
                    return { ok: true, result: page };
                }
                if (value.operation === 'overview') {
                    if (eventCase === 'refused') throw new PluginError({ code: 'deployment_access_denied' });
                    const empty = { rows: [], hasMore: false };
                    return { ok: true, result: { trend, previous: trend, pageviews: trend, breakdowns: {
                        device: empty, service: empty, path: null, referrer: null, event: page, browser: null,
                    } } };
                }
                expect(value.operation).toBe('trend');
                windows.push(selection);
                return { ok: true, result: trend };
            }
            throw new Error(`Unexpected Home Action ${id}`);
        };
        const unexpected = async (): Promise<never> => { throw new Error('Unexpected non-execute Action service'); };
        return {
            execute: execute as ActionsService['execute'], observe: unexpected, executeWithExecutionOrigin: unexpected,
            executeAdmittedTargetedOperation: unexpected, observeAdmittedTargetedOperation: unexpected,
            executeAdmittedTargetedOperationWithExecutionOrigin: unexpected,
        };
    }
    const host = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(4000);
    try {
        const invoke = (accountId: string, surface: 'ui' | 'agent', kind: 'events' | 'product' = 'events') => host.invokeAction(
            databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1),
            { ...address, serviceName: 'checkout', windowMs: 1000, measure: { kind } },
            { accountScope: { serverId: address.serverId, accountId }, surface,
                ...(surface === 'agent' ? { sessionId: 'requester-session', agentCaller: true } : {}),
                services: { actions: actionsFor(accountId) } },
        );
        const mounted = invoke(requesterId, 'ui');
        await expect(mounted).resolves.toMatchObject({
            status: 'comparable', change: 3, liveDeploymentId: 'serving', previousDeploymentId: 'previous-release',
            projectSourceId: sourceId, worsePercent: 64, worseEvent: { name: 'sign_up', changePercent: -64 },
            // More events in total must not hide that sign-ups fell; no saved funnel is needed to see it.
            productDetails: { events: [
                { key: 'sign_up', before: 50, after: 18, change: -0.64 }, { key: 'new_event', before: 0, after: 1, change: null },
            ] },
        });
        await expect(invoke(requesterId, 'agent')).resolves.toEqual(await mounted);
        await expect(mounted).resolves.toMatchObject({ serviceName: 'checkout', measure: { kind: 'events' } });
        const filters = [{ kind: 'service', operator: 'is', value: 'checkout' }];
        const before = { ...address, since: 999, until: 1999, bucketMs: 1000, filters };
        const after = { ...address, since: 3000, until: 4000, bucketMs: 1000, filters };
        expect(windows).toEqual([before, after, before, after]);
        expect(readReceipts.sort()).toEqual(['previous-release', 'previous-release', 'same-release', 'same-release', 'serving', 'serving']);
        await expect(invoke('outsider', 'agent')).rejects.toMatchObject({ code: 'deployment_access_denied' });
        for (const empty of ['unassigned', 'idle'] as const) {
            serving = empty;
            await expect(invoke(requesterId, 'ui')).resolves.toMatchObject({
                status: 'inconclusive', reasons: ['previous_deployment_required'],
            });
        }
        serving = 'missing';
        await expect(invoke(requesterId, 'agent')).resolves.toMatchObject({
            status: 'inconclusive', reasons: ['deployment_source_unavailable'],
        });
        expect(windows).toHaveLength(4);
        expect(readReceipts).toHaveLength(6);
        expect(analyticsReads.splice(0)).toHaveLength(8); // Two trend and two event reads per short comparison.

        serving = 'active';
        eventCase = 'demoted';
        const demoted = await invoke(requesterId, 'ui');
        expect.soft(demoted).toMatchObject({
            status: 'comparable', worsePercent: 64, worseEvent: { name: 'sign_up', changePercent: -64 },
            productDetails: { events: expect.arrayContaining([{ key: 'sign_up', before: 50, after: 18, change: -0.64 }]) },
        });
        expect.soft(demoted).not.toMatchObject({
            productDetails: { events: expect.arrayContaining([expect.objectContaining({ key: 'event-9' })]) },
        });
        expect.soft(analyticsReads.splice(0)).toHaveLength(6); // One continuation in each window.

        eventCase = 'gone';
        expect.soft(await invoke(requesterId, 'ui', 'product')).toMatchObject({
            status: 'comparable', change: 505, worsePercent: 100, worseEvent: { name: 'sign_up', changePercent: -100 },
            productDetails: { events: expect.arrayContaining([{ key: 'sign_up', before: 50, after: 0, change: -1 }]) },
        });
        expect.soft(analyticsReads.splice(0)).toHaveLength(4); // Two overviews, then one event continuation in each window.

        eventCase = 'failed-page';
        await expect.soft(invoke(requesterId, 'ui', 'product')).resolves.toMatchObject({
            status: 'inconclusive', liveDeploymentId: 'serving', previousDeploymentId: 'previous-release',
        });
        expect.soft(analyticsReads.splice(0)).toHaveLength(4);

        eventCase = 'empty-page';
        await expect.soft(invoke(requesterId, 'ui')).resolves.toMatchObject({ status: 'inconclusive' });
        expect.soft(analyticsReads.splice(0)).toHaveLength(6);

        eventCase = 'refused';
        await expect.soft(invoke(requesterId, 'ui', 'product')).rejects.toMatchObject({ code: 'deployment_access_denied' });
    } finally {
        vi.useRealTimers();
        await host.dispose();
    }
});

it('runs Collector comparison for the initiating Agent Session and refuses an outsider before dispatch', async () => {
    const address = { serverId: 'home', environmentId: 'app' };
    const owner = 'installed-owner';
    const requester = 'team-member';
    const collector = 'collector-machine';
    const collectorAction = parseQualifiedPluginActionId('happier.telemetry/actions/capture/regressions/compare-collector')!;
    const measure = { ...address, windowMs: 1000, measure: { kind: 'events' } };
    const environment = createDeploymentEnvironmentHeaderV1({
        serverId: address.serverId, id: address.environmentId, owner: { kind: 'team', teamId: 'team' },
        telemetryMachineId: collector, telemetryPlacement: 'machine',
    });
    const ownerBoundaries: unknown[] = [];
    const host = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate, activateAccount } });
    try {
        const unsupported = async (): Promise<never> => { throw new Error('Unexpected non-comparison service'); };
        const run = (accountId: string) => {
            const execute = async (id: unknown, input: typeof measure, options: { machineId?: string }) => {
                if (id === DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1) {
                    expect(input).toEqual(address);
                    return accountId === requester
                        ? DeploymentEnvironmentGetResultV1Schema.parse({ ok: true, environment, targetLinks: [] })
                        : DeploymentEnvironmentGetResultV1Schema.parse({ ok: false, error: 'deployment_access_denied' });
                }
                expect(id).toEqual(collectorAction);
                expect(options.machineId).toBe(collector);
                // This boundary delivers the typed child to the installed Collector. The
                // registered child uses the admitted reader's facts before opening history.
                return host.invokeAction(collectorAction.localId, input, {
                    surface: 'plugin', authority: 'account_automation', requesterAccount: { accountId },
                    services: { deploymentDatabases: {
                        listTargets: unsupported, resolve: unsupported, admit: unsupported,
                        admitTelemetryRead: async demand => {
                            ownerBoundaries.push({ accountId, owner, ...demand });
                            return { environment: { ...address, revision: 1 }, collectorMachineId: collector,
                                capabilities: { events: false } };
                        },
                    } },
                });
            };
            return host.invokeAction(databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1), measure, {
                surface: 'agent', sessionId: 'agent-session', agentCaller: true, authority: 'account_automation',
                accountScope: { serverId: address.serverId, accountId },
                services: { actions: { execute: execute as ActionsService['execute'],
                    observe: unsupported, executeWithExecutionOrigin: unsupported, executeAdmittedTargetedOperation: unsupported,
                    observeAdmittedTargetedOperation: unsupported, executeAdmittedTargetedOperationWithExecutionOrigin: unsupported } },
            });
        };
        await expect(run(requester)).resolves.toMatchObject({ status: 'inconclusive', reasons: ['events_disabled'] });
        await expect(run('outsider')).rejects.toMatchObject({ code: 'deployment_access_denied' });
        expect(ownerBoundaries).toEqual([{ ...address, accountId: requester, owner }]);
    } finally {
        await host.dispose();
    }
});

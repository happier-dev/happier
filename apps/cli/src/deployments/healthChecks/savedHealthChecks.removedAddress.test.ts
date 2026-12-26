import { afterEach, expect, it, vi } from 'vitest';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { HealthCheckSourceConfigV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { readAccountNoticeArtifactHeaderV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { createPlainAccountArtifactHttpBoundary } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { closeRemovedEnvironmentNoticesForHost } from '../deploymentServiceHealthNotices';
import { createSavedHealthChecksHost } from './savedHealthChecks';

afterEach(() => { vi.restoreAllMocks(); });

const observer = { machineId: 'controller', installationId: 'installation' };
const caller = { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' };
const environment = createDeploymentEnvironmentHeaderV1({ controllerMachineId: observer.machineId });
const link = (id: string, deletedAtMs?: number) => createDeploymentTargetLinkHeaderV1({ id, environmentId: environment.id,
    machines: [observer.machineId], members: [{ ...observer, state: 'active' }], ...(deletedAtMs ? { deletedAtMs } : {}) });
const domain = (id: string, targetLinkId: string) => DeploymentDomainHeaderV1Schema.parse({ v: 1, id, environmentId: environment.id,
    targetLinkId, revision: 1, state: 'active', createdByAccountId: 'owner', contentArtifactId: `${id}-content`,
    contentHeaderVersion: 1, contentBodyVersion: 1, createdAtMs: 1, updatedAtMs: 1 });
const check = (checkId: string, targetLinkId: string, config: HealthCheckSourceConfigV1['checks'][number]['config'] = {}): HealthCheckSourceConfigV1['checks'][number] => ({ checkId,
    kind: { pluginId: caller.pluginId, localId: 'http' }, config, periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
    binding: { kind: 'domain', domainId: checkId, targetLinkId, condition: 'domain_probe_failed' } });
const port = (config: HealthCheckSourceConfigV1['checks'][number]['config']): HealthCheckSourceConfigV1['checks'][number] => ({ ...check('port', ''), config, binding: { kind: 'healthCheck' } });

/** "shop" answers and "opening-hours" fails, so a mixed-up result is visible. */
function checksOf(checks: HealthCheckSourceConfigV1['checks'], input: Readonly<{ domains: readonly ReturnType<typeof domain>[];
    links: readonly ReturnType<typeof link>[]; hostnames?: Readonly<Record<string, string | null>>;
    accountId?: string; noticePublisher?: Parameters<typeof createSavedHealthChecksHost>[0]['onDomainRemoved'] }>) {
    const requested: string[] = [];
    const signal = new AbortController().signal;
    const sourceConfig: HealthCheckSourceConfigV1 = { v: 1, subject: { kind: 'environment', environmentId: environment.id }, checks };
    const noticePublisher = input.noticePublisher ? { onDomainRemoved: input.noticePublisher } : {};
    const host = createSavedHealthChecksHost({ serverId: 'profile', homeServerIdentityId: environment.serverId, sourceAccountId: input.accountId ?? 'owner',
        ...noticePublisher,
        resolveAdoptedDefinitionSet: () => ({ readPublicProjection: () => ({ kind: 'available', revision: '1', definitions: [{
            sourceInstanceId: 'health:environment', sourceConfig, eventRef: { pluginId: caller.pluginId, localId: 'health-status' },
            observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller } }] }) }) as never,
        readObserver: () => observer, now: () => 2000,
        openDomainArtifacts: async ids => ids.map(id => {
            const domainId = id.replace(/-content$/u, '');
            if (domainId === 'unopened') return { status: 'rejected', reason: Object.assign(new Error('No key'), { code: 'artifact_read_invalid' }) };
            const hostname = input.hostnames && domainId in input.hostnames ? input.hostnames[domainId] : `${domainId}.example.test`;
            return { status: 'fulfilled', value: { artifactId: id, header: { kind: 'deployment-domain.v1' },
                body: JSON.stringify(hostname === null ? { hostname, target: { kind: 'provider' } }
                    : { hostname, target: { service: 'web', containerPort: 3000 }, healthCheck: { path: '/', expectStatus: 200 } }),
                revision: { headerVersion: 1, bodyVersion: 1 } } as never };
        }) });
    const service = host.bind({ plugin: { id: caller.pluginId, version: '0.0.0' },
        contribution: { id: 'health-observer', qualifiedId: `${caller.pluginId}/backgroundServices/health-observer` },
        occurrenceId: 'occurrence', sourceCustody: { kind: 'managed', immutableGenerationId: 'generation', installSource: 'archive' },
        correlationId: 'correlation', surface: 'background', signal, retirementSignal: signal,
        resolveCurrentPluginMaterializationRef: () => caller, isOccurrenceCurrent: () => true } satisfies PluginInvocationServicesSeed, {
        actions: { execute: async (id: string) => id === 'deployments.environments.get'
            ? { ok: true, environment, targetLinks: input.links }
            : { ok: true, environmentId: environment.id, revision: environment.revision, domains: input.domains, nextCursor: null },
        } as unknown as ActionsService,
        http: { requestStream: async ({ url }: { url: string }) => {
            if (url.includes('refused')) throw new PluginError({ code: 'http_destination_refused', message: 'Refused', retryable: false });
            requested.push(new URL(url).hostname);
            return { status: url.includes('opening-hours') ? 503 : 200, finalUrl: url, headers: {}, chunks: (async function* () {})(), dispose: async () => {} };
        } } as unknown as HttpService })!;
    return { requested, sourceConfig,
        read: () => service.read({ sourceInstanceId: 'health:environment', checkIds: checks.map(value => value.checkId) }),
        setup: () => service.setup({ sourceInstanceId: 'health:environment', sourceConfig, heartbeatContributionId: 'health-heartbeat' }) };
}

const runtime = environment.runtimeTargetLinkId;
if (!runtime) throw new Error('fixture_runtime_target_link_missing');
const reachable = { endpoint: 'https://port.example.test/', expectStatus: 200 };

it('closes the removed address alert through each subscriber’s saved check publisher', async () => {
    const openByAccount: Record<string, (string | undefined)[]> = {};
    for (const accountId of ['owner', 'subscriber']) {
        const account = createPlainAccountArtifactHttpBoundary(accountId);
        const home = { credentials: account.credentials, serverId: environment.serverId, serverHttpBaseUrl: 'https://home.test' };
        const store = createCredentialedAccountArtifactStore(home.credentials, { serverIdentityId: home.serverId });
        for (const domainId of ['shop', 'opening-hours']) {
            await runWithServerHttpBaseUrl(home.serverHttpBaseUrl, () => store.writeNotice({
                accountId, title: `${domainId} needs attention`, type: 'update', healthPhase: 'open', resolved: false,
                body: 'Saved health check failed.', source: { kind: 'host', topic: 'service_health',
                    subject: { kind: 'domain', environmentId: environment.id, targetLinkId: runtime, domainId, condition: 'domain_probe_failed' } },
                page: { kind: 'host', page: 'environment', targetLinkId: runtime,
                    environment: { serverId: environment.serverId, projectSourceId: environment.projectSourceId, environmentId: environment.id } },
            }));
        }
        const f = checksOf([check('shop', runtime), check('opening-hours', runtime)], {
            accountId, links: [link(runtime)], domains: [domain('opening-hours', runtime)],
            noticePublisher: request => {
                expect(request.accountId).toBe(accountId);
                return closeRemovedEnvironmentNoticesForHost(home, request.environmentId, request.signal, request.domainId);
            },
        });
        await expect(f.read()).resolves.toEqual(expect.arrayContaining([
            expect.objectContaining({ checkId: 'shop', nextEligibleAt: null }),
        ]));
        openByAccount[accountId] = [...account.rows.values()].flatMap(row => {
            const header = readAccountNoticeArtifactHeaderV1(decodePlainArtifactStoredContent(String(row.header)));
            return header?.healthPhase === 'open' && header.source.kind === 'host' && header.source.topic === 'service_health'
                && header.source.subject.kind === 'domain' ? [header.source.subject.domainId] : [];
        }).sort();
    }
    expect(openByAccount).toEqual({ owner: ['opening-hours'], subscriber: ['opening-hours'] });
});

it('settles the check of a removed address by itself and reads every other check of the Environment', async () => {
    const f = checksOf([check('shop', runtime), check('opening-hours', runtime), port(reachable)],
        { links: [link(runtime)], domains: [domain('opening-hours', runtime)] });
    const results = await f.read();
    expect(results).toMatchObject([
        { checkId: 'shop', result: { status: 'unknown', observedAt: 2000, cause: { reason: 'domain_removed' } } },
        { checkId: 'opening-hours', result: { status: 'down', cause: { httpStatus: 503 } } },
        { checkId: 'port', result: { status: 'up' } },
    ]);
    // Nothing was read there, so the result makes no claim about where it was read from.
    expect(results[0]?.result.cause?.disclosure).toBeUndefined();
    expect(f.requested.sort()).toEqual(['opening-hours.example.test', 'port.example.test']);
});

it.each([
    ['its target link was removed', { links: [link(runtime), link('preview', 1)], domains: [domain('shop', runtime), domain('opening-hours', 'preview')] },
        check('opening-hours', 'preview'), 'domain_removed'],
    ['its address moved to another target link', { links: [link(runtime), link('preview')], domains: [domain('shop', runtime), domain('opening-hours', runtime)] },
        check('opening-hours', 'preview'), 'health_check_subject_mismatch'],
    ['its address has no hostname yet', { links: [link(runtime)], domains: [domain('shop', runtime), domain('opening-hours', runtime)],
        hostnames: { 'opening-hours': null } }, check('opening-hours', runtime), 'health_check_subject_unavailable'],
    ['its settings cannot be read', { links: [link(runtime)], domains: [domain('shop', runtime), domain('opening-hours', runtime)] },
        check('opening-hours', runtime, { keyword: 7 }), 'source_config_invalid'],
    ['its port settings cannot be read', { links: [link(runtime)], domains: [domain('shop', runtime)] },
        port({ endpoint: 7 }), 'source_config_invalid'],
    ['its kind is no longer installed', { links: [link(runtime)], domains: [domain('shop', runtime)] },
        { ...port({}), kind: { pluginId: 'com.example.health', localId: 'external' } }, 'health_check_kind_unavailable'],
    ['its address cannot be opened', { links: [link(runtime)], domains: [domain('shop', runtime), domain('unopened', runtime)] },
        check('unopened', runtime), 'deployment_content_unavailable'],
    ['the request to its address is refused', { links: [link(runtime)], domains: [domain('shop', runtime), domain('refused', runtime)] },
        check('refused', runtime), 'transport_incomplete'],
    ['the request to its port is refused', { links: [link(runtime)], domains: [domain('shop', runtime)] },
        port({ endpoint: 'https://refused.example.test/', expectStatus: 200 }), 'transport_incomplete'],
] as const)('reads the other checks when %s', async (_name, facts, broken, reason) => {
    const f = checksOf([broken, check('shop', runtime)], facts);
    expect(await f.read()).toMatchObject([
        { checkId: broken.checkId, result: { status: 'unknown', cause: { reason } } },
        { checkId: 'shop', result: { status: 'up' } },
    ]);
    expect(f.requested).toEqual(['shop.example.test']);
});

it('still refuses a new check on an address that does not exist', async () => {
    const f = checksOf([check('opening-hours', runtime), check('shop', runtime)],
        { links: [link(runtime)], domains: [domain('opening-hours', runtime)] });
    await expect(f.setup()).rejects.toMatchObject({ code: 'deployment_unavailable', details: { requiredFact: 'domainServingAddress' } });
    const unlinked = checksOf([check('shop', 'preview')], { links: [link(runtime)], domains: [domain('shop', runtime)] });
    await expect(unlinked.setup()).rejects.toMatchObject({ code: 'health_check_subject_mismatch' });
});

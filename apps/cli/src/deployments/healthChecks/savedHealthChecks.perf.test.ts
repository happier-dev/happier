import { describe, expect, it } from 'vitest';
import { MachineServicesDetailResultV1Schema } from '@happier-dev/protocol';
import { createSavedHealthChecksHost } from './savedHealthChecks';
import { HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
}

describe('savedHealthChecks performance (W3-11)', () => {
    it('runs onDomainResult callbacks concurrently with Promise.all', async () => {
        const gates = [deferred<void>(), deferred<void>()];
        const started: string[] = [];
        const caller = {
            pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
            machineId: 'm1',
            materializationId: 'installed',
        };
        const observer = { machineId: 'm1', installationId: 'i1' };
        const domainChecks = ['c1', 'c2'].map(checkId => ({
            checkId,
            kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' as const },
            binding: { kind: 'domain' as const, targetLinkId: 'link-1', domainId: `dom-${checkId}`, condition: 'domain_probe_failed' as const },
            periodMs: 30_000,
            consecutiveFailuresBeforeAlerting: 1,
            config: {},
        }));

        const host = createSavedHealthChecksHost({
            serverId: 'srv-1',
            homeServerIdentityId: 'home-1',
            resolveAdoptedDefinitionSet: () => ({
                readPublicProjection: () => ({
                    kind: 'available',
                    revision: 'rev-1',
                    definitions: [{
                        sourceInstanceId: 'src-1',
                        eventRef: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-check-failed' },
                        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
                        sourceConfig: {
                            v: 1,
                            subject: { kind: 'environment', environmentId: 'env-1' },
                            checks: domainChecks,
                        },
                    }],
                }),
            }) as any,
            readObserver: () => observer,
            async openDomainArtifact(artifactId) {
                return {
                    artifactId,
                    header: { kind: 'deployment-domain.v1', title: 'Domain' },
                    body: JSON.stringify({
                        hostname: `${artifactId}.example.test`,
                        target: { service: 'web', containerPort: 3000 },
                    }),
                    revision: { headerVersion: 1, bodyVersion: 1 },
                } as any;
            },
            async onDomainResult(ev) {
                const idx = started.length;
                started.push(ev.checkId);
                if (started.length === 2) {
                    gates[0]!.resolve();
                    gates[1]!.resolve();
                }
                await gates[idx]!.promise;
            },
        });

        const service = host.bind({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller,
            occurrenceId: 'occ-1',
            contribution: { id: 'observer' },
            plugin: { id: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 },
        } as any, {
            actions: {
                async execute(actionId: string, raw: any) {
                    if (actionId === 'deployments.environments.get') {
                        return {
                            ok: true,
                            environment: {
                                v: 1, id: 'env-1', serverId: 'home-1', projectSourceId: 'ps-1', revision: 1,
                                owner: { kind: 'account', accountId: 'acc-1' },
                                protection: 'production', purpose: 'standard',
                                deployerMode: 'managers', dataEditorMode: 'managers', dataAgentAccess: 'none',
                                controllerMachineId: 'm1', contentArtifactId: 'env-art',
                                contentHeaderVersion: 1, contentBodyVersion: 1,
                                createdByAccountId: 'acc-1', createdAtMs: 1000, updatedAtMs: 1000,
                                capabilities: {
                                    role: 'manager', read: true, deploy: true, editData: true,
                                    manageBindings: true, manageTargets: true, manage: true, delete: true,
                                },
                            },
                            targetLinks: [{
                                v: 1, id: 'link-1', environmentId: 'env-1', targetKind: 'ownServer',
                                role: 'runtime', revision: 1, state: 'deployed',
                                source: { kind: 'host', id: 'ownServer' },
                                machines: ['m1'],
                                members: [{ machineId: 'm1', installationId: 'i1', state: 'active' }],
                                contentArtifactId: 'link-art', contentHeaderVersion: 1, contentBodyVersion: 1,
                                createdByAccountId: 'acc-1', createdAtMs: 1000, updatedAtMs: 1000,
                            }],
                        };
                    }
                    if (actionId === 'deployments.domains.get') {
                        return {
                            ok: true,
                            environmentId: 'env-1',
                            revision: 1,
                            domain: {
                                v: 1, id: raw.domainId, environmentId: 'env-1', targetLinkId: 'link-1',
                                revision: 1, state: 'active', contentArtifactId: raw.domainId,
                                contentHeaderVersion: 1, contentBodyVersion: 1,
                                createdByAccountId: 'acc', createdAtMs: 1, updatedAtMs: 1, placements: [],
                            },
                        };
                    }
                    throw new Error(`Unexpected action ${actionId}`);
                },
            } as any,
            http: {
                async request() {
                    return { status: 200, headers: {}, body: new Uint8Array() };
                },
            } as any,
        })!;

        const res = await Promise.race([
            service.read({ sourceInstanceId: 'src-1', checkIds: ['c1', 'c2'] }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: onDomainResult callbacks were serialized')), 500)),
        ]);
        expect(res).toHaveLength(2);
        expect(started.sort()).toEqual(['c1', 'c2']);
    });

    it('runs onServiceResult callbacks concurrently with Promise.all', async () => {
        const gates = [deferred<void>(), deferred<void>()];
        const started: string[] = [];
        const caller = {
            pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1,
            machineId: 'm1',
            materializationId: 'installed',
        };
        const observer = { machineId: 'm1', installationId: 'i1' };
        const checks = ['s1', 's2'].map(checkId => ({
            checkId,
            kind: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'http' as const },
            binding: { kind: 'healthCheck' as const },
            periodMs: 30_000,
            consecutiveFailuresBeforeAlerting: 1,
            config: { endpoint: `http://127.0.0.1:8080/${checkId}`, expectStatus: 200 },
        }));

        const host = createSavedHealthChecksHost({
            serverId: 'srv-1',
            homeServerIdentityId: 'home-1',
            resolveAdoptedDefinitionSet: () => ({
                readPublicProjection: () => ({
                    kind: 'available',
                    revision: 'rev-1',
                    definitions: [{
                        sourceInstanceId: 'src-1',
                        eventRef: { pluginId: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1, localId: 'health-check-failed' },
                        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: caller },
                        sourceConfig: {
                            v: 1,
                            subject: { kind: 'machineService', machineId: 'm1', serviceId: 'svc-1' },
                            checks,
                        },
                    }],
                }),
            }) as any,
            readObserver: () => observer,
            openDomainArtifact: async () => null,
            async onServiceResult(ev) {
                const idx = started.length;
                started.push(ev.check.checkId);
                if (started.length === 2) {
                    gates[0]!.resolve();
                    gates[1]!.resolve();
                }
                await gates[idx]!.promise;
            },
        });

        const service = host.bind({
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            resolveCurrentPluginMaterializationRef: () => caller,
            occurrenceId: 'occ-1',
            contribution: { id: 'observer' },
            plugin: { id: HEALTH_CHECK_BUILTIN_PLUGIN_ID_V1 },
        } as any, {
            actions: {
                async execute(actionId: string) {
                    if (actionId === 'machines.services.detail') {
                        return MachineServicesDetailResultV1Schema.parse({ kind: 'service', service: {
                            serviceId: 'svc-1', name: 'Watched service', authority: 'machine', lifecyclePurpose: 'deployment',
                            generation: 'gen-1', state: 'running', watchId: 'svc-1', watchRevision: '1',
                            native: { phase: 'running', readiness: 'not_reported' },
                            nativeInstance: { adapter: { pluginId: caller.pluginId, localId: 'systemd' }, nativeResourceId: 'example.service' },
                            capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
                        } });
                    }
                    throw new Error(`Unexpected action ${actionId}`);
                },
            } as any,
            http: {
                async request() {
                    return { status: 200, headers: {}, body: new Uint8Array() };
                },
            } as any,
        })!;

        const res = await Promise.race([
            service.read({ sourceInstanceId: 'src-1', checkIds: ['s1', 's2'] }),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Deadlock: onServiceResult callbacks were serialized')), 500)),
        ]);
        expect(res).toHaveLength(2);
        expect(started.sort()).toEqual(['s1', 's2']);
    });
});

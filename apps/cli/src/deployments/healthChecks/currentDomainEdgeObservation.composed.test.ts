import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { HealthCheckDefinitionV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createDaemonHostResourceRead } from '@/rpc/handlers/daemonHostResourceRead';
import { createDeferred } from '@/testkit/async/deferred';
import { finiteHealthCheckResult } from './finiteHealthCheckResult';

describe('current Domain edge through the installed Action and Resource watch', () => {
    it('withdraws a refused Domain read to unknown on the open Resource', async () => {
        const mounted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
        const signal = new AbortController();
        let watch: Awaited<ReturnType<ReturnType<typeof createDaemonHostResourceRead>['observeAdmitted']>> | undefined;
        try {
            const observer = { machineId: 'machine-a', installationId: 'installation-a' };
            const environment = createDeploymentEnvironmentHeaderV1({ ingress: { kind: 'edgeCaddy', edgeMachineId: 'machine-edge' } });
            const targetLink = createDeploymentTargetLinkHeaderV1({ machines: ['machine-runtime'],
                members: [{ machineId: 'machine-runtime', installationId: 'installation-runtime', state: 'active' }] });
            const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'domain', environmentId: environment.id,
                targetLinkId: targetLink.id, revision: 1, state: 'active', contentArtifactId: 'artifact-domain',
                contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account-owner',
                createdAtMs: 1000, updatedAtMs: 1000 });
            const domainBinding = { kind: 'domain' as const, domainId: domain.id, targetLinkId: targetLink.id, condition: 'domain_probe_failed' as const };
            // Only the Environment's own health check speaks for its availability; a check on a Domain stays the Domain's.
            const check = HealthCheckDefinitionV1Schema.parse({ checkId: 'http',
                kind: { pluginId: 'happier.machine.services', localId: 'http' },
                binding: { kind: 'environmentHealth', domainId: domain.id, targetLinkId: targetLink.id },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 });
            const proof = mounted.registry.currentDomainEdgeObservation;
            if (!proof) throw new Error('The installed registry did not own current Domain observation');
            const publish = () => proof.publish({ sourceInstanceId: 'saved', checkId: check.checkId, kind: 'http',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check, environment, targetLink, domain, observer,
                result: finiteHealthCheckResult({ observer, vantage: 'outside' }, 'http', 1000, 995, 'up') });
            publish();
            const publishCertificate = () => proof.publish({ sourceInstanceId: 'saved', checkId: 'certificate', kind: 'certificate',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check: HealthCheckDefinitionV1Schema.parse({ ...check, checkId: 'certificate', binding: domainBinding,
                    kind: { pluginId: 'happier.machine.services', localId: 'certificate' } }),
                environment, targetLink, domain, observer, tlsKind: 'custom',
                result: finiteHealthCheckResult({ observer, vantage: 'outside' }, 'certificate', 2000, 1995, 'up',
                    { notBefore: 0, notAfter: 3000 }) });
            publishCertificate();
            let domainRefusal: 'deployment_unavailable' | 'deployment_access_denied' | null = null;
            let currentTargetLink = targetLink;
            let currentDomain = domain;
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                const path = new URL(String(request.url)).pathname;
                if (path === `/v1/deployments/environments/${environment.id}`) return { status: 200,
                    data: { ok: true, environment, targetLinks: [currentTargetLink] } };
                if (path === `/v1/deployments/environments/${environment.id}/domains`) return { status: 200,
                    data: domainRefusal ? { ok: false, error: domainRefusal }
                        : { ok: true, environmentId: environment.id, revision: environment.revision, domains: [currentDomain], nextCursor: null } };
                if (path === `/v1/deployments/environments/${environment.id}/domains/${domain.id}`) return { status: 200,
                    data: domainRefusal ? { ok: false, error: domainRefusal }
                        : { ok: true, environmentId: environment.id, revision: environment.revision, domain: currentDomain } };
                throw new Error(`Unexpected Home request ${path}`);
            });
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`;
            const deps = createDaemonDeploymentActionDeps({ credentials: { token, encryption: null },
                serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: observer.machineId,
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                runtime: { async acquire() { throw new Error('A current read cannot acquire native deployment effects'); } } });
            vi.spyOn(Date, 'now').mockReturnValue(2000);
            const executor = createActionExecutor(deps);
            const resource = createDaemonHostResourceRead({ readAccountId: () => 'account-owner',
                resolveActionExecutor: async () => executor });
            const reference = { hostRead: 'deployments.health.edge' as const,
                input: { serverId: 'home', machineId: observer.machineId, environmentId: environment.id,
                    targetLinkId: targetLink.id, domainIds: [domain.id] } };
            const context = { signal: signal.signal, localActionContext: { surface: 'cli' as const,
                authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account-owner' } };
            let changed = (_digest: string) => {};
            const invalidated = new Promise<string>(resolve => { changed = resolve; });
            const errors: unknown[] = [];
            watch = await resource.observeAdmitted(reference, observer.machineId, context, signal.signal, changed, error => { errors.push(error); }, true);
            const content = await watch.readInitialContent?.();
            expect(content).toMatchObject({ digest: watch.digest, contentType: 'application/json' });
            if (!content) throw new Error('Expected the admitted edge health baseline');
            expect(JSON.parse(Buffer.from(content.bytesBase64, 'base64').toString('utf8')))
                .toMatchObject({ ok: true, observation: { status: 'up', machineId: 'machine-edge' },
                    domainHealth: [{ domainId: domain.id, facts: { certificate: { state: 'expiresSoon', expiresAt: 3000 },
                        needsYou: { cause: 'certificate', vantage: 'outside' } } }] });
            domainRefusal = 'deployment_unavailable';
            const withdrawn = await resource.read(reference, observer.machineId, context);
            expect(withdrawn.value).toMatchObject({ ok: true, observation: null, domainHealth: [] });
            expect(await invalidated).toBe(withdrawn.digest);
            expect(proof.read(environment.id, targetLink.id)).toBeNull();
            expect(errors).toEqual([]);
            await watch.dispose();
            watch = undefined;
            domainRefusal = null;
            publishCertificate();
            currentTargetLink = { ...targetLink, revision: targetLink.revision + 1 };
            expect((await resource.read(reference, observer.machineId, context)).value)
                .toMatchObject({ ok: true, observation: null, domainHealth: [{ domainId: domain.id,
                    facts: { availability: 'not_checked', certificate: { state: 'not_checked' }, needsYou: null }, observations: [] }] });
            currentTargetLink = targetLink;
            publishCertificate();
            currentDomain = { ...domain, revision: domain.revision + 1 };
            expect((await resource.read(reference, observer.machineId, context)).value)
                .toMatchObject({ ok: true, observation: null, domainHealth: [{ domainId: domain.id,
                    domainRevision: currentDomain.revision, facts: { availability: 'not_checked' }, observations: [] }] });
            currentDomain = domain;
            publish();
            domainRefusal = 'deployment_access_denied';
            expect((await resource.read(reference, observer.machineId, context)).value)
                .toMatchObject({ ok: true, observation: null, domainHealth: [],
                    domainHealthRefusals: [{ domainId: domain.id, reason: 'deployment_access_denied' }] });
            expect(proof.read(environment.id, targetLink.id)).toBeNull();
        } finally { signal.abort(); await watch?.dispose(); vi.restoreAllMocks(); await mounted.dispose(); }
    });

    it('preserves off-page edge proof and wakes selected Domain watches when off-page edge changes', async () => {
        const mounted = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
            runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
        const signal = new AbortController();
        const baselineRead = createDeferred();
        const releaseBaseline = createDeferred();
        const firstEmission = createDeferred();
        const releaseEmission = createDeferred();
        const finalEmission = createDeferred<string>();
        const settleReadyWork = () => new Promise<void>(resolve => setImmediate(resolve));
        let watch: Awaited<ReturnType<ReturnType<typeof createDaemonHostResourceRead>['observeAdmitted']>> | undefined;
        try {
            const observer = { machineId: 'machine-a', installationId: 'installation-a' };
            const environment = createDeploymentEnvironmentHeaderV1({ ingress: { kind: 'edgeCaddy', edgeMachineId: 'machine-edge' } });
            const targetLink = createDeploymentTargetLinkHeaderV1({ machines: ['machine-runtime'],
                members: [{ machineId: 'machine-runtime', installationId: 'installation-runtime', state: 'active' }] });
            const selectedDomain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'selected-domain', environmentId: environment.id,
                targetLinkId: targetLink.id, revision: 1, state: 'active', contentArtifactId: 'artifact-selected',
                contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account-owner',
                createdAtMs: 1000, updatedAtMs: 1000 });
            const offPageDomain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'off-page-domain', environmentId: environment.id,
                targetLinkId: targetLink.id, revision: 1, state: 'active', contentArtifactId: 'artifact-off-page',
                contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account-owner',
                createdAtMs: 1000, updatedAtMs: 1000 });
            const offPageCheck = HealthCheckDefinitionV1Schema.parse({ checkId: 'http-off-page',
                kind: { pluginId: 'happier.machine.services', localId: 'http' },
                binding: { kind: 'environmentHealth', domainId: offPageDomain.id, targetLinkId: targetLink.id },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 });
            const selectedCertCheck = HealthCheckDefinitionV1Schema.parse({ checkId: 'cert-selected',
                kind: { pluginId: 'happier.machine.services', localId: 'certificate' },
                binding: { kind: 'domain', domainId: selectedDomain.id, targetLinkId: targetLink.id, condition: 'domain_probe_failed' },
                config: {}, periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 });
            const proof = mounted.registry.currentDomainEdgeObservation;
            if (!proof) throw new Error('The installed registry did not own current Domain observation');
            const publishOffPage = (status: 'up' | 'down', observedAt: number) => proof.publish({
                sourceInstanceId: 'saved', checkId: offPageCheck.checkId, kind: 'http',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check: offPageCheck, environment, targetLink, domain: offPageDomain, observer,
                result: finiteHealthCheckResult({ observer, vantage: 'outside' }, 'http', observedAt, observedAt - 5, status),
            });
            publishOffPage('up', 1000);
            proof.publish({
                sourceInstanceId: 'saved', checkId: selectedCertCheck.checkId, kind: 'certificate',
                caller: { pluginId: 'happier.machine.services', machineId: observer.machineId, materializationId: 'installed' },
                occurrenceId: 'occurrence', check: selectedCertCheck, environment, targetLink, domain: selectedDomain, observer,
                tlsKind: 'custom', result: finiteHealthCheckResult({ observer, vantage: 'outside' }, 'certificate', 2000, 1995, 'up',
                    { notBefore: 0, notAfter: 9000 }),
            });
            let refuseSelected = false;
            let domainReads = 0;
            const requestPaths: string[] = [];
            vi.spyOn(axios, 'request').mockImplementation(async request => {
                const path = new URL(String(request.url)).pathname;
                requestPaths.push(path);
                if (path === `/v1/deployments/environments/${environment.id}`) return { status: 200,
                    data: { ok: true, environment, targetLinks: [targetLink] } };
                if (path === `/v1/deployments/environments/${environment.id}/domains`) {
                    if (++domainReads === 1) {
                        baselineRead.resolve();
                        await releaseBaseline.promise;
                    }
                    return { status: 200, data: refuseSelected ? { ok: false, error: 'deployment_access_denied' }
                        : { ok: true, environmentId: environment.id, revision: environment.revision,
                            domains: [selectedDomain, offPageDomain], nextCursor: null } };
                }
                if (path === `/v1/deployments/environments/${environment.id}/domains/${selectedDomain.id}`) return { status: 200,
                    data: refuseSelected ? { ok: false, error: 'deployment_access_denied' }
                        : { ok: true, environmentId: environment.id, revision: environment.revision, domain: selectedDomain } };
                if (path === `/v1/deployments/environments/${environment.id}/domains/${offPageDomain.id}`) return { status: 200,
                    data: { ok: true, environmentId: environment.id, revision: environment.revision, domain: offPageDomain } };
                throw new Error(`Unexpected Home request ${path}`);
            });
            const token = `header.${Buffer.from(JSON.stringify({ sub: 'account-owner' })).toString('base64url')}.signature`;
            const deps = createDaemonDeploymentActionDeps({ credentials: { token, encryption: null },
                serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: observer.machineId,
                resolveRequesterIdentity: async () => ({ kind: 'unknown', reason: 'requester_authority_unavailable' }),
                runtime: { async acquire() { throw new Error('A current read cannot acquire native deployment effects'); } } });
            vi.spyOn(Date, 'now').mockReturnValue(2000);
            const executor = createActionExecutor(deps);
            const resource = createDaemonHostResourceRead({ readAccountId: () => 'account-owner',
                resolveActionExecutor: async () => executor });
            const reference = { hostRead: 'deployments.health.edge' as const,
                input: { serverId: 'home', machineId: observer.machineId, environmentId: environment.id,
                    targetLinkId: targetLink.id, domainIds: [selectedDomain.id] } };
            const context = { signal: signal.signal, localActionContext: { surface: 'cli' as const,
                authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account-owner' } };
            const delivered: string[] = [];
            const opening = resource.observeAdmitted(reference, observer.machineId, context, signal.signal, async (digest) => {
                delivered.push(digest);
                if (delivered.length === 1) {
                    firstEmission.resolve();
                    await releaseEmission.promise;
                } else finalEmission.resolve(digest);
            }, () => {}, true);
            await baselineRead.promise;
            publishOffPage('down', 2100);
            publishOffPage('up', 2200);
            publishOffPage('down', 2300);
            await settleReadyWork();
            const readsWhileOpening = domainReads;
            releaseBaseline.resolve();
            watch = await opening;
            expect(readsWhileOpening).toBe(1);
            const initial = await watch.readInitialContent?.();
            expect(JSON.parse(Buffer.from(initial?.bytesBase64 ?? '', 'base64').toString('utf8')))
                .toMatchObject({ ok: true, observation: { status: 'up', machineId: 'machine-edge' },
                domainHealth: [{ domainId: selectedDomain.id }] });
            await firstEmission.promise;
            expect(domainReads).toBe(2);
            publishOffPage('up', 2400);
            publishOffPage('down', 2500);
            publishOffPage('up', 2600);
            await settleReadyWork();
            expect(domainReads).toBe(2);
            expect(delivered).toHaveLength(1);
            releaseEmission.resolve();
            const nextDigest = await finalEmission.promise;
            expect(domainReads).toBe(3);
            const updated = await resource.read(reference, observer.machineId, context);
            expect(nextDigest).toBe(updated.digest);
            expect(updated.value).toMatchObject({ ok: true, observation: { status: 'up', machineId: 'machine-edge' },
                domainHealth: [{ domainId: selectedDomain.id }] });
            await watch.dispose();
            watch = undefined;
            refuseSelected = true;
            requestPaths.length = 0;
            expect((await resource.read(reference, observer.machineId, context)).value).toMatchObject({
                ok: true, observation: null, observationUnavailableReason: 'deployment_access_denied', domainHealth: [],
                domainHealthRefusals: [{ domainId: selectedDomain.id, reason: 'deployment_access_denied' }],
            });
            expect(requestPaths.map(path => path.split('/').at(-1))).toEqual([
                environment.id, environment.id, 'domains',
            ]);
        } finally {
            releaseBaseline.resolve();
            releaseEmission.resolve();
            signal.abort();
            await watch?.dispose();
            vi.restoreAllMocks();
            await mounted.dispose();
        }
    });
});

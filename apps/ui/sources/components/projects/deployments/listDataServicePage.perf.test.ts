import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentActionInputSchemasV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');

describe('listDataServicePage performance & deduplication contracts (Finding #10)', () => {
    beforeEach(() => homes.reset());
    afterEach(() => standardCleanup());

    it('eliminates the sequential environments.list waterfall when data.page carries runtimeTargetLinks and skips size RPCs for unsupported engines', async () => {
        const serverIdentityId = 'srv_data_page_perf_1';
        const serverId = await homes.addHome({
            name: 'Data Page Home',
            serverUrl: 'https://data-page-perf.test',
            serverIdentityId,
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
            currentAccount: true,
        });
        const machineId = 'machine-db-1';
        const installationId = 'install-db-1';
        const account = await captureLazyActionAccountContext(serverId);
        const lifetime = account.accountLifetime;

        const link1 = createDeploymentTargetLinkHeaderV1({
            id: 'link-db-1',
            environmentId: 'env-db-1',
            source: { kind: 'host', id: 'own-server' },
            targetKind: 'ownServer',
            activeDeploymentId: 'dep-1',
            machines: [machineId],
            members: [{ machineId, installationId, state: 'active' }],
        });
        const link2 = createDeploymentTargetLinkHeaderV1({
            id: 'link-db-2',
            environmentId: 'env-db-2',
            source: { kind: 'host', id: 'own-server' },
            targetKind: 'ownServer',
            activeDeploymentId: 'dep-2',
            machines: [machineId],
            members: [{ machineId, installationId, state: 'active' }],
        });
        const env1 = createDeploymentEnvironmentHeaderV1({
            id: 'env-db-1',
            serverId: serverIdentityId,
            projectSourceId: 'source-db',
            controllerMachineId: machineId,
            runtimeTargetLinkId: link1.id,
            contentArtifactId: 'art-db-1',
        });
        const env2 = createDeploymentEnvironmentHeaderV1({
            id: 'env-db-2',
            serverId: serverIdentityId,
            projectSourceId: 'source-db',
            controllerMachineId: machineId,
            runtimeTargetLinkId: link2.id,
            contentArtifactId: 'art-db-2',
        });

        const baseDetail1 = createDeploymentEnvironmentDetailV1({ environment: env1 });
        const baseDetail2 = createDeploymentEnvironmentDetailV1({ environment: env2 });
        const templateBase = {
            templateRef: {
                sourceId: 'apps',
                itemId: 'app-1',
                version: '1.0.0',
                ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` },
            },
            definition: {
                kind: 'stored' as const,
                contentRevision: 1,
                composeDigest: `sha256:${'b'.repeat(64)}`,
            },
        };
        const content1 = {
            ...baseDetail1.content,
            template: {
                ...templateBase,
                services: ['app', 'postgres', 'redis'],
                data: [
                    { service: 'postgres', engine: 'postgres' as const },
                    { service: 'redis', engine: 'redis' as const },
                ],
            },
        };
        const content2 = {
            ...baseDetail2.content,
            template: {
                ...templateBase,
                services: ['app', 'mysql', 'cache'],
                data: [
                    { service: 'mysql', engine: 'mysql' as const },
                    { service: 'cache', engine: 'sqlite' as const },
                ],
            },
        };

        const writer = await captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: env1.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'App 1' },
                body: JSON.stringify(content1),
            });
            await writer.createArtifactDocument({
                artifactId: env2.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'App 2' },
                body: JSON.stringify(content2),
            });
        } finally {
            writer.dispose();
        }

        const bundled = await homes.request('https://data-page-perf.test/v1/artifacts/read', {
            method: 'POST',
            headers: { Authorization: `Bearer ${writer.credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ artifactIds: [env1.contentArtifactId, env2.contentArtifactId] }),
        });
        const batch = await bundled.json();
        const artifacts = batch.items.flatMap((item: { ok: boolean; artifact?: unknown }) => item.ok ? [item.artifact] : []);

        homes.answer(serverId, '/v1/deployments/data-services', {
            body: {
                ok: true,
                items: [{ environment: env1 }, { environment: env2 }],
                artifacts,
                runtimeTargetLinks: [link1, link2],
                nextCursor: null,
                coverage: 'complete',
            },
        });
        homes.answer(serverId, '/v1/deployments/environments', {
            body: {
                ok: true,
                items: [env1, env2],
                runtimeTargetLinks: [link1, link2],
                nextCursor: null,
                coverage: 'complete',
            },
        });

        const sizeCalls: Array<{ environmentId: string; service: string }> = [];
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId,
            installationId,
            actionId: 'deployments.data.size',
            tokenEpoch: 0,
            execute: async raw => {
                const operand = DeploymentActionInputSchemasV1['deployments.data.size'].parse(raw);
                sizeCalls.push({ environmentId: operand.environmentId, service: operand.service });
                return {
                    ok: true,
                    size: {
                        service: operand.service,
                        deploymentId: operand.deploymentId,
                        size: { status: 'available', bytes: 4096, measurement: 'database_bytes', observedAtMs: 1000 },
                        growth: { status: 'unavailable', reason: 'no_previous_sample' },
                    },
                };
            },
        });

        const baselineRequests = homes.requests.length;
        const transport = createDeploymentReadTransport(lifetime);
        const result = await transport.listDataServicePage!(
            { ...lifetime.scope, projectSourceId: 'source-db' },
            {},
            { signal: new AbortController().signal },
        );

        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error('expected ok');
        expect(result.value.items).toHaveLength(2);
        expect(result.value.items[0]?.databaseSizes).toEqual([
            expect.objectContaining({ service: 'postgres', size: expect.objectContaining({ status: 'available', bytes: 4096 }) }),
            expect.objectContaining({ service: 'redis', size: { status: 'unavailable', reason: 'unsupported_engine' } }),
        ]);
        expect(result.value.items[1]?.databaseSizes).toEqual([
            expect.objectContaining({ service: 'mysql', size: expect.objectContaining({ status: 'available', bytes: 4096 }) }),
            expect.objectContaining({ service: 'cache', size: { status: 'unavailable', reason: 'unsupported_engine' } }),
        ]);

        const deltaRequests = homes.requests.slice(baselineRequests);
        const dataPageHttpCount = deltaRequests.filter(r => new URL(r.path, 'https://x.invalid').pathname === '/v1/deployments/data-services').length;
        const envListHttpCount = deltaRequests.filter(r => new URL(r.path, 'https://x.invalid').pathname === '/v1/deployments/environments').length;

        // Measured contract:
        // - 1 data-services page HTTP call
        // - 0 sequential environments.list HTTP calls (down from 1)
        // - 2 deployments.data.size RPCs for postgres+mysql (down from 4; redis+sqlite skipped)
        expect({ dataPageHttpCount, envListHttpCount, sizeRpcCount: sizeCalls.length }).toEqual({
            dataPageHttpCount: 1,
            envListHttpCount: 0,
            sizeRpcCount: 2,
        });
        account.dispose();
    });

    it('deduplicates concurrent in-flight deployments.data.size RPCs per controller machine and preserves per-caller abort isolation', async () => {
        const serverIdentityId = 'srv_data_dedupe_perf_1';
        const serverId = await homes.addHome({
            name: 'Data Dedupe Home',
            serverUrl: 'https://data-dedupe-perf.test',
            serverIdentityId,
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
            currentAccount: true,
        });
        const machineId = 'machine-dedupe-1';
        const installationId = 'install-dedupe-1';
        const account = await captureLazyActionAccountContext(serverId);
        const lifetime = account.accountLifetime;

        const link = createDeploymentTargetLinkHeaderV1({
            id: 'link-dedupe-1',
            environmentId: 'env-dedupe-1',
            source: { kind: 'host', id: 'own-server' },
            targetKind: 'ownServer',
            activeDeploymentId: 'dep-dedupe-1',
            machines: [machineId],
            members: [{ machineId, installationId, state: 'active' }],
        });
        const env = createDeploymentEnvironmentHeaderV1({
            id: 'env-dedupe-1',
            serverId: serverIdentityId,
            projectSourceId: 'source-dedupe',
            controllerMachineId: machineId,
            runtimeTargetLinkId: link.id,
            contentArtifactId: 'art-dedupe-1',
        });
        const baseDetail = createDeploymentEnvironmentDetailV1({ environment: env });
        const content = {
            ...baseDetail.content,
            template: {
                templateRef: {
                    sourceId: 'apps',
                    itemId: 'app-dedupe',
                    version: '1.0.0',
                    ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` },
                },
                definition: {
                    kind: 'stored' as const,
                    contentRevision: 1,
                    composeDigest: `sha256:${'b'.repeat(64)}`,
                },
                services: ['postgres'],
                data: [{ service: 'postgres', engine: 'postgres' as const }],
            },
        };

        const writer = await captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: env.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Dedupe App' },
                body: JSON.stringify(content),
            });
        } finally {
            writer.dispose();
        }
        const bundled = await homes.request('https://data-dedupe-perf.test/v1/artifacts/read', {
            method: 'POST',
            headers: { Authorization: `Bearer ${writer.credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ artifactIds: [env.contentArtifactId] }),
        });
        const batch = await bundled.json();
        const artifacts = batch.items.flatMap((item: { ok: boolean; artifact?: unknown }) => item.ok ? [item.artifact] : []);

        homes.answer(serverId, '/v1/deployments/data-services', {
            body: {
                ok: true,
                items: [{ environment: env }],
                artifacts,
                runtimeTargetLinks: [link],
                nextCursor: null,
                coverage: 'complete',
            },
        });
        homes.answer(serverId, '/v1/deployments/environments', {
            body: {
                ok: true,
                items: [env],
                runtimeTargetLinks: [link],
                nextCursor: null,
                coverage: 'complete',
            },
        });

        let releaseSize!: () => void;
        const sizeGate = new Promise<void>(resolve => { releaseSize = resolve; });
        let sizeRpcCount = 0;
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId,
            installationId,
            actionId: 'deployments.data.size',
            tokenEpoch: 0,
            execute: async raw => {
                const operand = DeploymentActionInputSchemasV1['deployments.data.size'].parse(raw);
                sizeRpcCount += 1;
                await sizeGate;
                return {
                    ok: true,
                    size: {
                        service: operand.service,
                        deploymentId: operand.deploymentId,
                        size: { status: 'available', bytes: 8192, measurement: 'database_bytes', observedAtMs: 2000 },
                        growth: { status: 'unavailable', reason: 'no_previous_sample' },
                    },
                };
            },
        });

        const transport = createDeploymentReadTransport(lifetime);
        const scope = { ...lifetime.scope, projectSourceId: 'source-dedupe' };
        const abort1 = new AbortController();
        const abort2 = new AbortController();

        const firstPromise = transport.listDataServicePage!(scope, {}, { signal: abort1.signal });
        const secondPromise = transport.listDataServicePage!(scope, {}, { signal: abort2.signal });

        // Wait until the single deduplicated size RPC has been dispatched.
        await new Promise(resolve => setTimeout(resolve, 100));
        // Abort caller 1 while caller 2 is still waiting; caller 2 must still succeed on the shared RPC.
        abort1.abort();
        releaseSize();

        const [first, second] = await Promise.all([firstPromise, secondPromise]);
        expect(first).toMatchObject({ ok: false, failure: { code: 'cancelled' } });
        expect(second.ok).toBe(true);
        if (second.ok) {
            expect(second.value.items[0]?.databaseSizes?.[0]?.size).toMatchObject({ status: 'available', bytes: 8192 });
        }
        // Measured contract: 2 concurrent callers -> 1 deployments.data.size RPC.
        expect(sizeRpcCount).toBe(1);
        account.dispose();
    });

    it('falls back to environments.list when an older server omits runtimeTargetLinks on data.page while still skipping unsupported engines', async () => {
        const serverIdentityId = 'srv_data_fallback_perf_1';
        const serverId = await homes.addHome({
            name: 'Data Fallback Home',
            serverUrl: 'https://data-fallback-perf.test',
            serverIdentityId,
            accountId: 'account-owner',
            accountEncryptionMode: 'plain',
            currentAccount: true,
        });
        const machineId = 'machine-fb-1';
        const installationId = 'install-fb-1';
        const account = await captureLazyActionAccountContext(serverId);
        const lifetime = account.accountLifetime;

        const link = createDeploymentTargetLinkHeaderV1({
            id: 'link-fb-1',
            environmentId: 'env-fb-1',
            source: { kind: 'host', id: 'own-server' },
            targetKind: 'ownServer',
            activeDeploymentId: 'dep-fb-1',
            machines: [machineId],
            members: [{ machineId, installationId, state: 'active' }],
        });
        const env = createDeploymentEnvironmentHeaderV1({
            id: 'env-fb-1',
            serverId: serverIdentityId,
            projectSourceId: 'source-fb',
            controllerMachineId: machineId,
            runtimeTargetLinkId: link.id,
            contentArtifactId: 'art-fb-1',
        });
        const baseDetail = createDeploymentEnvironmentDetailV1({ environment: env });
        const content = {
            ...baseDetail.content,
            template: {
                templateRef: {
                    sourceId: 'apps',
                    itemId: 'app-fb',
                    version: '1.0.0',
                    ref: { kind: 'content' as const, digest: `sha256:${'a'.repeat(64)}` },
                },
                definition: {
                    kind: 'stored' as const,
                    contentRevision: 1,
                    composeDigest: `sha256:${'b'.repeat(64)}`,
                },
                services: ['postgres', 'redis'],
                data: [
                    { service: 'postgres', engine: 'postgres' as const },
                    { service: 'redis', engine: 'redis' as const },
                ],
            },
        };

        const writer = await captureLazyActionAccountContext(serverId);
        try {
            await writer.createArtifactDocument({
                artifactId: env.contentArtifactId,
                header: { kind: 'deployment-environment.v1', title: 'Fallback App' },
                body: JSON.stringify(content),
            });
        } finally {
            writer.dispose();
        }
        const bundled = await homes.request('https://data-fallback-perf.test/v1/artifacts/read', {
            method: 'POST',
            headers: { Authorization: `Bearer ${writer.credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ artifactIds: [env.contentArtifactId] }),
        });
        const batch = await bundled.json();
        const artifacts = batch.items.flatMap((item: { ok: boolean; artifact?: unknown }) => item.ok ? [item.artifact] : []);

        // Omit runtimeTargetLinks to simulate an older server.
        homes.answer(serverId, '/v1/deployments/data-services', {
            body: {
                ok: true,
                items: [{ environment: env }],
                artifacts,
                nextCursor: null,
                coverage: 'complete',
            },
        });
        homes.answer(serverId, '/v1/deployments/environments', {
            body: {
                ok: true,
                items: [env],
                runtimeTargetLinks: [link],
                nextCursor: null,
                coverage: 'complete',
            },
        });

        let sizeRpcCount = 0;
        await answerExternalActionAccountForHome(homes, serverId, {
            machineId,
            installationId,
            actionId: 'deployments.data.size',
            tokenEpoch: 0,
            execute: async raw => {
                const operand = DeploymentActionInputSchemasV1['deployments.data.size'].parse(raw);
                sizeRpcCount += 1;
                return {
                    ok: true,
                    size: {
                        service: operand.service,
                        deploymentId: operand.deploymentId,
                        size: { status: 'available', bytes: 2048, measurement: 'database_bytes', observedAtMs: 3000 },
                        growth: { status: 'unavailable', reason: 'no_previous_sample' },
                    },
                };
            },
        });

        const baselineRequests = homes.requests.length;
        const transport = createDeploymentReadTransport(lifetime);
        const result = await transport.listDataServicePage!(
            { ...lifetime.scope, projectSourceId: 'source-fb' },
            {},
            { signal: new AbortController().signal },
        );

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.items[0]?.databaseSizes).toEqual([
                expect.objectContaining({ service: 'postgres', size: expect.objectContaining({ status: 'available', bytes: 2048 }) }),
                expect.objectContaining({ service: 'redis', size: { status: 'unavailable', reason: 'unsupported_engine' } }),
            ]);
        }
        const deltaRequests = homes.requests.slice(baselineRequests);
        const envListHttpCount = deltaRequests.filter(r => new URL(r.path, 'https://x.invalid').pathname === '/v1/deployments/environments').length;
        expect({ envListHttpCount, sizeRpcCount }).toEqual({ envListHttpCount: 1, sizeRpcCount: 1 });
        account.dispose();
    });
});

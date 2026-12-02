import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { readAccountTelemetryCollectorKeyPins } = await import('./externalActionAccountTransport');

let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null = null;
let serverId: string;
const serverIdentityId = 'srv_telemetry_pin_coalesce';
const accountId = 'owner';
const machineId = 'collector-1';

beforeEach(async () => {
    await homes.reset();
    serverId = await homes.addHome({
        name: 'Telemetry Pin Coalesce',
        serverUrl: 'https://telemetry-pin-coalesce.test',
        serverIdentityId,
        accountId,
        accountEncryptionMode: 'plain',
        currentAccount: true,
        active: false,
    });
    account = await captureLazyActionAccountContext(serverId);
});

afterEach(async () => {
    account?.dispose();
    account = null;
    await homes.reset();
});

async function seedEnvironmentFixture(environmentId: string, seedByte: number) {
    const installation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seedByte));
    const installationKeyFingerprint = computeMachineInstallationKeyFingerprintV1(installation.publicKey);
    const detail = createDeploymentEnvironmentDetailV1();
    const contentArtifactId = `artifact-${environmentId}-${seedByte}`;
    const header = createDeploymentEnvironmentHeaderV1({
        id: environmentId,
        serverId: serverIdentityId,
        projectSourceId: detail.environment.projectSourceId,
        contentArtifactId,
        telemetryMachineId: machineId,
    });
    const collector = {
        machineId,
        installationKeyFingerprint,
    };
    const contentBody = {
        ...detail.content,
        telemetryCollector: collector,
    };
    await account!.createArtifactDocument({
        artifactId: contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environmentId },
        body: JSON.stringify(contentBody),
    });
    return { header, collector };
}

function environmentListRequests() {
    return homes.requests.filter((request) => request.path.split('?')[0] === '/v1/deployments/environments');
}

function artifactReadRequests() {
    return homes.requests.filter((request) => request.path.split('?')[0] === '/v1/artifacts/read');
}

describe('externalActionAccountTransport telemetry collector key-pin coalescing', () => {
    it('coalesces 4 concurrent telemetry pin reads for the same Environment into 1 /v1/deployments/environments request and reads fresh pins after settlement', async () => {
        let current = await seedEnvironmentFixture('env-prod', 7);
        let releaseGate: (() => void) | null = null;
        let gateArmed = true;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });

        homes.answer(serverId, '/v1/deployments/environments', {
            select: async () => {
                if (gateArmed) {
                    gateArmed = false;
                    await gate;
                }
                return {
                    body: { ok: true, items: [current.header], nextCursor: null, coverage: 'complete' },
                };
            },
        });

        // 4 concurrent telemetry authorizations (matches Environment Telemetry tab open: 2 reads + 2 follows).
        const pending = [
            readAccountTelemetryCollectorKeyPins(account!, ['env-prod']),
            readAccountTelemetryCollectorKeyPins(account!, ['env-prod']),
            readAccountTelemetryCollectorKeyPins(account!, ['env-prod']),
            readAccountTelemetryCollectorKeyPins(account!, ['env-prod']),
        ];

        try {
            await vi.waitFor(() => {
                expect(environmentListRequests()).toHaveLength(1);
            });
            await new Promise((resolve) => setTimeout(resolve, 15));
        } finally {
            releaseGate?.();
        }

        const results = await Promise.all(pending);
        for (const pins of results) {
            expect(pins).toEqual([{ environmentId: 'env-prod', collector: current.collector }]);
        }

        // Cost contract: 4 concurrent pin reads share 1 /v1/deployments/environments and 1 /v1/artifacts/read.
        expect(environmentListRequests()).toHaveLength(1);
        expect(artifactReadRequests()).toHaveLength(1);

        // Real-change control (zero TTL cache): after settlement, a rotated collector key is read fresh.
        current = await seedEnvironmentFixture('env-prod', 9);
        const fresh = await readAccountTelemetryCollectorKeyPins(account!, ['env-prod']);
        expect(fresh).toEqual([{ environmentId: 'env-prod', collector: current.collector }]);
        expect(environmentListRequests()).toHaveLength(2);
    });

    it('keeps the shared in-flight pin read alive for remaining callers when one joined caller aborts and preserves requested id order', async () => {
        const envA = await seedEnvironmentFixture('env-a', 11);
        const envB = await seedEnvironmentFixture('env-b', 13);
        let releaseGate: (() => void) | null = null;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });

        homes.answer(serverId, '/v1/deployments/environments', {
            select: async () => {
                await gate;
                return {
                    body: { ok: true, items: [envA.header, envB.header], nextCursor: null, coverage: 'complete' },
                };
            },
        });

        const abortedCaller = new AbortController();
        const first = readAccountTelemetryCollectorKeyPins(account!, ['env-a', 'env-b'], abortedCaller.signal);
        const second = readAccountTelemetryCollectorKeyPins(account!, ['env-b', 'env-a']);

        try {
            await vi.waitFor(() => {
                expect(environmentListRequests()).toHaveLength(1);
            });
            abortedCaller.abort();
        } finally {
            releaseGate?.();
        }

        const [firstResult, secondResult] = await Promise.allSettled([first, second]);
        expect(firstResult.status).toBe('rejected');
        expect(secondResult.status).toBe('fulfilled');
        if (secondResult.status === 'fulfilled') {
            expect(secondResult.value).toEqual([
                { environmentId: 'env-b', collector: envB.collector },
                { environmentId: 'env-a', collector: envA.collector },
            ]);
        }
        expect(environmentListRequests()).toHaveLength(1);
    });
});

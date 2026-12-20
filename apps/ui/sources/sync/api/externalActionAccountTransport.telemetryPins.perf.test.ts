import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, projectDeploymentReadAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { executeOriginalAccountActionTransport, readAccountTelemetryCollectorKeyPins } = await import('./externalActionAccountTransport');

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

    it('coalesces 4 concurrent pin reads across separate captureLazyActionAccountContext instances for the same Account into 1 Environment GET and 1 Artifact read', async () => {
        const current = await seedEnvironmentFixture('env-prod', 17);
        let releaseGate: (() => void) | null = null;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });

        homes.answer(serverId, '/v1/deployments/environments', {
            select: async () => {
                await gate;
                return {
                    body: { ok: true, items: [current.header], nextCursor: null, coverage: 'complete' },
                };
            },
        });

        const controllers = [new AbortController(), new AbortController(), new AbortController(), new AbortController()];
        const accounts = await Promise.all(controllers.map((controller) => captureLazyActionAccountContext(serverId, controller.signal)));

        try {
            // Mirrors Environment Telemetry tab open: 4 independent Action contexts
            // (2 finite reads + 2 live watches) concurrently reading collector key pins.
            const pending = accounts.map((ctx, index) =>
                readAccountTelemetryCollectorKeyPins(ctx, ['env-prod'], controllers[index]!.signal),
            );

            try {
                await vi.waitFor(() => {
                    expect(environmentListRequests().length).toBeGreaterThanOrEqual(1);
                });
                await new Promise((resolve) => setTimeout(resolve, 15));
            } finally {
                releaseGate?.();
            }

            const results = await Promise.all(pending);
            for (const pins of results) {
                expect(pins).toEqual([{ environmentId: 'env-prod', collector: current.collector }]);
            }

            // Cost contract: 4 concurrent Action contexts for the same Account share 1 Environment GET and 1 Artifact read.
            expect(environmentListRequests()).toHaveLength(1);
            expect(artifactReadRequests()).toHaveLength(1);
        } finally {
            for (const ctx of accounts) ctx.dispose();
        }
    });

    it('keeps a shared pin read alive across separate Action contexts when the initiating caller aborts and disposes its context', async () => {
        const current = await seedEnvironmentFixture('env-prod', 19);
        let releaseGate: (() => void) | null = null;
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });

        homes.answer(serverId, '/v1/deployments/environments', {
            select: async () => {
                await gate;
                return {
                    body: { ok: true, items: [current.header], nextCursor: null, coverage: 'complete' },
                };
            },
        });

        const firstController = new AbortController();
        const secondController = new AbortController();
        const firstAccount = await captureLazyActionAccountContext(serverId, firstController.signal);
        const secondAccount = await captureLazyActionAccountContext(serverId, secondController.signal);

        try {
            const first = readAccountTelemetryCollectorKeyPins(firstAccount, ['env-prod'], firstController.signal)
                .finally(() => { firstAccount.dispose(); });
            const second = readAccountTelemetryCollectorKeyPins(secondAccount, ['env-prod'], secondController.signal);

            try {
                await vi.waitFor(() => {
                    expect(environmentListRequests()).toHaveLength(1);
                });
                firstController.abort();
                await expect(first).rejects.toThrow();
            } finally {
                releaseGate?.();
            }

            const pins = await second;
            expect(pins).toEqual([{ environmentId: 'env-prod', collector: current.collector }]);
            expect(environmentListRequests()).toHaveLength(1);
            expect(artifactReadRequests()).toHaveLength(1);
        } finally {
            firstAccount.dispose();
            secondAccount.dispose();
        }
    });

    it('keeps distinct Homes/Accounts and restricted requestAuthorization contexts strictly isolated', async () => {
        const primary = await seedEnvironmentFixture('env-shared-id', 23);
        const secondServerIdentityId = 'srv_telemetry_pin_coalesce_other';
        const secondServerId = await homes.addHome({
            name: 'Telemetry Pin Other Home',
            serverUrl: 'https://telemetry-pin-other.test',
            serverIdentityId: secondServerIdentityId,
            accountId: 'other-account',
            accountEncryptionMode: 'plain',
            currentAccount: false,
            active: false,
        });
        const otherAccount = await captureLazyActionAccountContext(secondServerId);
        const restrictedAccount = await captureLazyActionAccountContext(serverId, undefined, async () => ({
            'x-custom-proof': '1',
        }));

        try {
            const otherInstallation = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(29));
            const otherCollector = {
                machineId: 'collector-other',
                installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(otherInstallation.publicKey),
            };
            const otherDetail = createDeploymentEnvironmentDetailV1();
            const otherArtifactId = 'artifact-other-29';
            const otherHeader = createDeploymentEnvironmentHeaderV1({
                id: 'env-shared-id',
                serverId: secondServerIdentityId,
                projectSourceId: otherDetail.environment.projectSourceId,
                contentArtifactId: otherArtifactId,
                telemetryMachineId: otherCollector.machineId,
            });
            await otherAccount.createArtifactDocument({
                artifactId: otherArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'env-shared-id' },
                body: JSON.stringify({ ...otherDetail.content, telemetryCollector: otherCollector }),
            });

            let releaseGate: (() => void) | null = null;
            const gate = new Promise<void>((resolve) => {
                releaseGate = resolve;
            });
            homes.answer(serverId, '/v1/deployments/environments', {
                select: async () => {
                    await gate;
                    return {
                        body: { ok: true, items: [primary.header], nextCursor: null, coverage: 'complete' },
                    };
                },
            });
            homes.answer(secondServerId, '/v1/deployments/environments', {
                select: async () => {
                    await gate;
                    return {
                        body: { ok: true, items: [otherHeader], nextCursor: null, coverage: 'complete' },
                    };
                },
            });

            const pending = [
                readAccountTelemetryCollectorKeyPins(account!, ['env-shared-id']),
                readAccountTelemetryCollectorKeyPins(otherAccount, ['env-shared-id']),
                readAccountTelemetryCollectorKeyPins(restrictedAccount, ['env-shared-id']),
            ];

            try {
                await vi.waitFor(() => {
                    expect(environmentListRequests()).toHaveLength(3);
                });
            } finally {
                releaseGate?.();
            }

            const [primaryPins, otherPins, restrictedPins] = await Promise.all(pending);
            expect(primaryPins).toEqual([{ environmentId: 'env-shared-id', collector: primary.collector }]);
            expect(otherPins).toEqual([{ environmentId: 'env-shared-id', collector: otherCollector }]);
            expect(restrictedPins).toEqual([{ environmentId: 'env-shared-id', collector: primary.collector }]);
            expect(environmentListRequests()).toHaveLength(3);
        } finally {
            otherAccount.dispose();
            restrictedAccount.dispose();
        }
    });

    it('coalesces concurrent savedHealthWatcher key-pin reads across multiple watchers on the same Environment into 1 Environment GET and 1 Artifact read (W14)', async () => {
        const e2eeServerIdentityId = 'srv_saved_health_pin_coalesce';
        const e2eeServerId = await homes.addHome({
            name: 'Saved Health Pin Coalesce',
            serverUrl: 'https://saved-health-pin-coalesce.test',
            serverIdentityId: e2eeServerIdentityId,
            accountId: 'member-reader',
            accountEncryptionMode: 'plain',
            currentAccount: false,
            active: false,
        });
        const e2eeAccount = await captureLazyActionAccountContext(e2eeServerId);
        try {
            const watchers = [1, 2, 3].map((index) => {
                const keyPair = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(40 + index));
                const machineId = `watcher-${index}`;
                const installationId = `install-${index}`;
                return {
                    machineId,
                    installationId,
                    keyPair,
                    publicKeyB64: encodeBase64(keyPair.publicKey, 'base64url'),
                    pin: {
                        machineId,
                        installationId,
                        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(keyPair.publicKey),
                    },
                };
            });
            const watcherByMachine = new Map(watchers.map((w) => [w.machineId, w]));
            const detail = createDeploymentEnvironmentDetailV1();
            const contentArtifactId = 'artifact-env-saved-health-pins';
            const header = createDeploymentEnvironmentHeaderV1({
                id: 'env-shared',
                serverId: e2eeServerIdentityId,
                projectSourceId: detail.environment.projectSourceId,
                contentArtifactId,
            });
            await e2eeAccount.createArtifactDocument({
                artifactId: contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'env-shared' },
                body: JSON.stringify({
                    ...detail.content,
                    savedHealthWatcherPins: watchers.map((w) => w.pin),
                }),
            });

            let releaseGate: (() => void) | null = null;
            let gateArmed = true;
            const gate = new Promise<void>((resolve) => {
                releaseGate = resolve;
            });

            homes.answer(e2eeServerId, '/v1/deployments/environments', {
                select: async () => {
                    if (gateArmed) {
                        gateArmed = false;
                        await gate;
                    }
                    return {
                        body: { ok: true, items: [header], nextCursor: null, coverage: 'complete' },
                    };
                },
            });
            homes.answer(e2eeServerId, '/v1/actions/action.invoke/execution-authorization', {
                select: async (body) => {
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const { envelope } = parsed;
                    if (envelope.v !== 2 || !envelope.deploymentReadAdmission || !('action' in envelope.deploymentReadAdmission)) {
                        throw new Error('Expected v2 savedHealthWatcher envelope');
                    }
                    const watcher = watcherByMachine.get(parsed.machineId)!;
                    return {
                        body: ExternalActionExecutionAuthorizationV1Schema.parse({
                            v: 1,
                            token: `auth-${watcher.machineId}`,
                            telemetryReadInstallationPublicKey: watcher.publicKeyB64,
                            binding: {
                                serverIdentityId: e2eeServerIdentityId,
                                accountId: 'member-reader',
                                authentication: { kind: 'account', tokenEpoch: 0 },
                                actionId: 'action.invoke',
                                contributedActionId: formatQualifiedPluginActionId(envelope.deploymentReadAdmission.action),
                                requestId: envelope.requestId,
                                target: envelope.target,
                                machineId: watcher.machineId,
                                installationId: watcher.installationId,
                                custodianAccountId: 'author-account',
                                accountEncryptionMode: 'e2ee',
                                machineRuntimeDemand: envelope.machineRuntimeDemand,
                                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                                telemetryCollectorCodec: true,
                                deploymentReadAdmission: envelope.deploymentReadAdmission,
                            },
                        }),
                    };
                },
            });
            homes.answer(e2eeServerId, '/v1/actions/action.invoke', {
                select: async (body) => {
                    const parsed = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
                    const { envelope, executionAuthorization } = parsed;
                    const watcher = watcherByMachine.get(parsed.machineId)!;
                    const material = openManagedControllerActionCodecV1({
                        authorization: executionAuthorization!,
                        machineId: watcher.machineId,
                        installationId: watcher.installationId,
                        serverIdentityId: e2eeServerIdentityId,
                        installationPrivateKey: watcher.keyPair.secretKey,
                    });
                    if (!material) throw new Error('Failed to open savedHealthWatcher codec');
                    const binding = projectExternalActionEncryptionBindingV2(executionAuthorization!.binding);
                    const opened = openExternalActionRequestV2({
                        binding,
                        envelope,
                        material,
                        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                    });
                    if (!opened) throw new Error('Failed to open savedHealthWatcher request');
                    return {
                        body: prepareExternalActionResponseV2({
                            binding,
                            request: envelope,
                            material,
                            executedMachineId: watcher.machineId,
                            randomBytes: getRandomBytes,
                            execution: { ok: true, result: { items: [] } },
                        }).response,
                    };
                },
            });

            const invokeWatcher = (watcher: (typeof watchers)[number], index: number) => {
                const input = {
                    action: ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1,
                    input: { serverId: e2eeServerIdentityId, environmentId: 'env-shared', triggerIds: [`trig-${index}`] },
                };
                const scope = projectDeploymentReadAdmissionV1('action.invoke', input);
                if (!scope || !('action' in scope) || !('savedHealthWatcher' in scope)) {
                    throw new Error('Expected savedHealthWatcher admission');
                }
                return executeOriginalAccountActionTransport({
                    account: e2eeAccount,
                    accountMode: 'plain',
                    binding: {
                        serverIdentityId: e2eeServerIdentityId,
                        accountId: 'member-reader',
                        authentication: { kind: 'account', tokenEpoch: 0 },
                        actionId: 'action.invoke',
                        requestId: `req-watcher-${index}`,
                        target: { kind: 'machine', machineId: watcher.machineId },
                    },
                    input,
                    telemetryCollector: { scope, accountMode: 'e2ee' },
                });
            };

            const envListForHome = () => homes.requests.filter(
                (r) => r.serverId === e2eeServerId && r.path.split('?')[0] === '/v1/deployments/environments',
            );
            const artifactReadsForHome = () => homes.requests.filter(
                (r) => r.serverId === e2eeServerId && r.path.split('?')[0] === '/v1/artifacts/read',
            );

            const pending = watchers.map((watcher, index) => invokeWatcher(watcher, index + 1));
            try {
                await vi.waitFor(() => {
                    expect(envListForHome().length).toBeGreaterThanOrEqual(1);
                });
                await new Promise((resolve) => setTimeout(resolve, 15));
            } finally {
                releaseGate?.();
            }

            const results = await Promise.all(pending);
            for (const result of results) {
                expect(result).toEqual({ ok: true, result: { items: [] } });
            }
            // Cost contract: 3 concurrent savedHealthWatcher reads on the same Environment share 1 Environment GET and 1 Artifact read.
            expect(envListForHome()).toHaveLength(1);
            expect(artifactReadsForHome()).toHaveLength(1);

            // Real-change control (zero TTL cache): after settlement, a subsequent read fetches fresh pins.
            const next = await invokeWatcher(watchers[0]!, 99);
            expect(next).toEqual({ ok: true, result: { items: [] } });
            expect(envListForHome()).toHaveLength(2);
            expect(artifactReadsForHome()).toHaveLength(2);
        } finally {
            e2eeAccount.dispose();
        }
    });
});

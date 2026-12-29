import { tmpdir } from 'node:os';
import { configuration } from '@/configuration';
import type { DeploymentContentV1, DeploymentReceiptHeaderV1, DeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/contracts/v1';
import { authorizePluginExecLaunchForHost } from '@/plugins/runtime/invocation/services/exec';
import { readColdNativeComposeProjectInventoryForHost } from '@/daemon/local/services/launch/nativeComposeDiscovery';
import { readNativeComposeEngine } from '@/daemon/local/services/launch/nativeComposeEngine';
import { waitForColdDockerEngineConnection } from '@/daemon/local/services/launch/dockerEngineObservation';
import { createNativeComposeImageIdentity, normalizeNativeComposePlatform } from '@/daemon/local/services/launch/nativeComposeImageIdentity';
import { createNativeComposeLifecycle } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { createOwnServerNativeRuntime } from './nativeRuntime';
import { resolveOwnServerDeploymentIdentityForHost } from './paths';

export type InterruptedOwnServerDeploymentObservation = Readonly<{
    health: 'healthy' | 'unverified' | 'unhealthy';
    currentDeploymentId?: string;
}> | 'not_switched' | 'no_workload' | 'unavailable' | 'unsupported';

/** Recover the effect from surviving Docker objects, using the existing native readiness wait. */
export async function observeInterruptedOwnServerDeployment(input: Readonly<{
    serverId: string; machineId: string; installationId: string; link: DeploymentTargetLinkHeaderV1;
    deployment: DeploymentReceiptHeaderV1; content: DeploymentContentV1; signal: AbortSignal; isCurrent(): boolean;
    markUnconfirmed(): Promise<void>;
}>): Promise<InterruptedOwnServerDeploymentObservation> {
    const { content, deployment, link, signal } = input;
    const basis = content.ownServer?.approvedInputBasis;
    if (!basis || basis.ownServer?.rollout !== 'recreate' || deployment.targetLinkId !== link.id
        || link.members.length !== 1 || basis.members.length !== 1) return 'unsupported';
    const member = basis.members[0];
    if (member?.machineId !== input.machineId || member.installationId !== input.installationId) return 'unsupported';
    const projection = basis.runtimeProjections?.[0] ?? basis;
    const excluded = new Set(basis.health?.filter(service => !service.participates).map(service => service.service));
    if (!projection.services.length) return 'unsupported';
    const identity = await resolveOwnServerDeploymentIdentityForHost({ happierHomeDir: configuration.happyHomeDir,
        serverId: input.serverId, environmentId: deployment.environmentId });
    const runtime = createOwnServerNativeRuntime({ cwd: configuration.happyHomeDir, signal, isCurrent: input.isCurrent });
    const tool = await runtime.exec.systemTools.resolve({ toolId: 'docker', purpose: 'deployment-native-compose',
        cwd: configuration.happyHomeDir, signal });
    const launch = await authorizePluginExecLaunchForHost(runtime.exec, { executable: tool.executable, args: [],
        cwd: configuration.happyHomeDir }, { agentIsolation: null, signal });
    try {
        let nativeReadFailed = false;
        const run = async (args: readonly string[]) => {
            const result = await runtime.nativeIo.run({ command: launch.command, args: [...launch.args, ...args],
                cwd: launch.cwd!, env: launch.env, signal });
            if (result.exitCode !== 0) nativeReadFailed = true;
            return result;
        };
        const discover = () => readColdNativeComposeProjectInventoryForHost({ ...identity, projectName: projection.physicalProjectName,
            composeServices: projection.services, run });
        let inventory = await discover();
        if (!inventory && nativeReadFailed) {
            // Release admission while the existing Engine observer reconnects.
            await input.markUnconfirmed();
            await waitForColdDockerEngineConnection(launch, signal);
            inventory = await discover();
        }
        if (!inventory) return 'unavailable';
        if (!inventory.hasContainers) return 'no_workload';
        const { targets } = inventory;
        if (link.activeDeploymentId && link.activeDeploymentId !== deployment.id && targets.every(target => target !== null
            && target.deploymentId === link.activeDeploymentId
            && target.containers.every(row => row.state === 'running'))) return 'not_switched';
        const activeTargets = targets.filter(target => target !== null);
        if (activeTargets.length !== projection.services.length
            || activeTargets.some(target => target.deploymentId !== deployment.id || target.restorationForDeploymentId)) return 'unavailable';
        const images = createNativeComposeImageIdentity({ async run(args) {
            const result = await run(args);
            return { ...result, exitCode: result.exitCode ?? -1 };
        }, async directory() { return tmpdir(); } });
        const engine = await readNativeComposeEngine({ io: runtime.nativeIo, command: launch.command, prefix: launch.args,
            cwd: launch.cwd!, env: launch.env, signal });
        const observers = await Promise.all(activeTargets.map(async (target, index) => {
            const composeService = projection.services[index]!;
            const platform = projection.servicePlatforms?.[index]?.platform;
            const pins = content.images.filter(pin => pin.service === composeService && (platform === undefined
                || normalizeNativeComposePlatform(pin.platform) === normalizeNativeComposePlatform(platform)));
            const [pin] = pins;
            if (pins.length !== 1 || !pin) return null;
            for (const row of target.containers) {
                if (!row.nativeImageId) return null;
                await images.prove(row.nativeImageId, pin);
            }
            const args = ['compose', '--project-name', target.project];
            const capture = createNativeComposeLifecycle({ args, io: runtime.nativeIo, engineId: engine.id,
                environment: { composeService, containerIds: target.containerIds } });
            capture.bindLaunch({ ...launch, args: [...launch.args, ...args] });
            return { capture, checksHealth: !excluded.has(composeService) };
        }));
        if (observers.some(observer => observer === null)) return 'unavailable';
        const services = observers.filter(observer => observer !== null);
        const controller = new AbortController();
        const waitSignal = AbortSignal.any([signal, controller.signal]);
        try {
            // A failed check ends the deploy even while a different service is still starting.
            const checks = services.map(async ({ capture, checksHealth }) => {
                if (!checksHealth) return 'unverified';
                const health = await capture.settledHealth({ signal: waitSignal, justStarted: true });
                if (health === 'unhealthy' || health === 'unknown') controller.abort();
                return health;
            });
            const results = await Promise.allSettled(checks);
            signal.throwIfAborted();
            if (results.some(result => result.status === 'fulfilled' && result.value === 'unhealthy')) {
                const observed = await Promise.all(services.map(({ capture }) => capture.lifecycle.inspect({ signal })));
                return { health: 'unhealthy', ...(observed.every(row => row.phase === 'running')
                    ? { currentDeploymentId: deployment.id } : {}) };
            }
            if (!results.every(result => result.status === 'fulfilled'
                && (result.value === 'healthy' || result.value === 'unverified'))) return 'unavailable';
            return { health: results.some(result => result.status === 'fulfilled' && result.value === 'healthy') ? 'healthy' : 'unverified',
                currentDeploymentId: deployment.id };
        } finally { controller.abort(); }
    } finally {
        await settleDeploymentCleanup('launch_lease', () => launch.release(), 'deployment.receipt_recovery.cleanup');
        await settleDeploymentCleanup('settle_native', runtime.settleNative, 'deployment.receipt_recovery.cleanup');
    }
}

import { posix } from 'node:path';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentTemplateV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTemplates';
import type { OwnServerDeploymentSourceV1 } from '@happier-dev/deployments/contracts/v1';

export type NativeComposeStorageWarning = Readonly<{
    kind: 'writable_source' | 'concurrent_writers';
    service: string;
    target: string;
    replicas?: number;
}>;
export type NativeComposeStorageReview = Readonly<{
    warnings: readonly NativeComposeStorageWarning[];
    durableData: 'present' | 'absent';
}>;

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mountTarget(value: string): string {
    return posix.normalize(value).replace(/\/+$/u, '') || '/';
}

function readEffectiveMounts(definition: Readonly<Record<string, unknown>>, image: Readonly<Record<string, unknown>> | undefined) {
    const mounts = new Map<string, Readonly<Record<string, unknown>>>();
    for (const mount of Array.isArray(definition.volumes) ? definition.volumes : []) {
        if (record(mount) && typeof mount.target === 'string') mounts.set(mountTarget(mount.target), mount);
    }
    // These native mounts mask an image VOLUME at the same destination.
    for (const target of Array.isArray(definition.tmpfs) ? definition.tmpfs : []) {
        if (typeof target === 'string') mounts.set(mountTarget(target.split(':')[0]), { type: 'tmpfs' });
    }
    for (const kind of ['configs', 'secrets'] as const) {
        for (const mount of Array.isArray(definition[kind]) ? definition[kind] : []) {
            const source = typeof mount === 'string' ? mount : record(mount) && typeof mount.source === 'string' ? mount.source : undefined;
            let target = record(mount) && typeof mount.target === 'string' ? mount.target
                : source ? kind === 'secrets' ? `/run/secrets/${source}` : `/${source}` : undefined;
            // Compose long-syntax secrets also accept a filename relative
            // to /run/secrets; explicit absolute targets keep their path.
            if (kind === 'secrets' && target && !posix.isAbsolute(target)) target = posix.join('/run/secrets', target);
            if (target) mounts.set(mountTarget(target), { type: kind, read_only: true });
        }
    }
    const config = image && record(image.config) ? image.config : undefined;
    for (const target of Object.keys(config && record(config.Volumes) ? config.Volumes : {})) {
        const normalized = mountTarget(target);
        if (!mounts.has(normalized)) mounts.set(normalized, { type: 'volume' });
    }
    return mounts;
}

function isWritableMount(mount: Readonly<Record<string, unknown>>): boolean {
    return mount.type !== 'tmpfs' && mount.type !== 'configs' && mount.type !== 'secrets' && mount.read_only !== true;
}

export function hasNativeComposeWritableVolume(definition: Readonly<Record<string, unknown>>, image?: Readonly<Record<string, unknown>>): boolean {
    return [...readEffectiveMounts(definition, image).values()].some(isWritableMount);
}

/** A Run can reuse a mount definition only when its writable storage is created by that Run's Compose project. */
export function readDisposableNativeComposeVolumes(input: Readonly<{
    model: unknown;
    service: Readonly<Record<string, unknown>>;
    project: string;
    sourceProject: string;
    isolatedModel?: unknown;
}>): Record<string, unknown> | null {
    if (!record(input.model)) return null;
    const volumes: Record<string, unknown> = {};
    for (const mount of readEffectiveMounts(input.service, undefined).values()) {
        if (mount.type === 'bind' && mount.read_only === true || mount.type === 'tmpfs') continue;
        if (mount.type !== 'volume') return null;
        if (mount.source === undefined) continue;
        if (typeof mount.source !== 'string') return null;
        const volume = record(input.model.volumes) ? input.model.volumes[mount.source] : undefined;
        const isolated = record(input.isolatedModel) && record(input.isolatedModel.volumes)
            ? input.isolatedModel.volumes[mount.source] : undefined;
        const isolatedName = `${input.project}_${mount.source}`;
        if (!record(volume) || volume.name !== `${input.sourceProject}_${mount.source}`
            || !record(isolated) || isolated.name !== isolatedName || volume.external
            || volume.driver !== undefined && volume.driver !== 'local'
            || record(volume.driver_opts) && Object.keys(volume.driver_opts).length) return null;
        volumes[mount.source] = { ...volume, name: isolatedName };
    }
    return volumes;
}

/** Admission consumes native Compose's effective mounts and the image owner's
 * proven CONFIG bytes. Container read_only never makes image volumes read-only. */
export async function inspectNativeComposeStorage(input: Readonly<{
    model: Readonly<Record<string, unknown>>;
    imageConfigs: ReadonlyMap<string, Readonly<Record<string, unknown>>> | undefined;
    runtimeMachineCount: number;
    /** Start-first runs two physical generations beside each other. */
    requireStateless?: true;
    previewData?: Readonly<{ projectName: string;
        volumes: readonly Pick<DeploymentTemplateV1['volumes'][number], 'service' | 'target'>[];
        namedVolumes?: OwnServerDeploymentSourceV1['namedVolumes'] }>;
    isUnchangedManifestSource(path: string): Promise<boolean>;
}>): Promise<NativeComposeStorageReview> {
    const warnings: NativeComposeStorageWarning[] = [];
    let hasDurableData = false;
    const multipleMachines = input.runtimeMachineCount > 1;
    const refuse = (service: string, target: string, reason: 'writable_storage' | 'unsupported_storage'): never => {
        throw new PluginError({ code: 'stateful_service_multi_machine', message: 'This storage requires a single runtime machine',
            details: { service, target, reason } });
    };
    for (const [service, definition] of Object.entries(record(input.model.services) ? input.model.services : {})) {
        if (!record(definition)) continue;
        const deploy = record(definition.deploy) ? definition.deploy : undefined;
        const replicas = typeof definition.scale === 'number' ? definition.scale : typeof deploy?.replicas === 'number' ? deploy.replicas : 1;
        const image = input.imageConfigs?.get(service);
        if (input.imageConfigs && !image) throw new PluginError({ code: 'native_failed', message: 'Image storage metadata is unavailable',
            details: { reason: 'deployment_image_identity_unavailable' } });
        const mounts = readEffectiveMounts(definition, image);
        const previewData = input.imageConfigs ? input.previewData : undefined;
        for (const data of previewData?.volumes.filter(volume => volume.service === service) ?? []) {
            const mount = mounts.get(mountTarget(data.target));
            const source = typeof mount?.source === 'string' ? mount.source : undefined;
            const volume = source && record(input.model.volumes) ? input.model.volumes[source] : undefined;
            // Receipt-backed runtime bindings and native restore candidates already own their physical allocation.
            const retained = previewData?.namedVolumes?.find(binding => binding.volume === source);
            if (mount?.type !== 'volume' || !source || mount.read_only === true || !record(volume)
                || !retained && (volume.external === true || record(volume.external))
                || volume.driver !== undefined && volume.driver !== 'local'
                || record(volume.driver_opts) && Object.keys(volume.driver_opts).length > 0
                || volume.name !== (retained?.physicalName ?? `${previewData?.projectName}_${source}`)) {
                throw new PluginError({ code: 'native_failed', message: 'Preview database storage must belong to its Compose project',
                    details: { reason: 'preview_data_volume_not_isolated', service, target: data.target } });
            }
        }
        for (const [target, mount] of mounts) {
            const writable = isWritableMount(mount);
            if (writable && input.requireStateless) throw new PluginError({ code: 'native_failed', message: 'Start-first requires stateless services',
                details: { reason: 'deployment_start_first_unavailable' } });
            if (!input.imageConfigs) continue;
            if (mount.type === 'volume') {
                hasDurableData = true;
                if (typeof mount.source === 'string') {
                    const volume = record(input.model.volumes) ? input.model.volumes[mount.source] : undefined;
                    const options = record(volume) && record(volume.driver_opts) ? volume.driver_opts : undefined;
                    const networkDriver = options && (typeof options.type === 'string' && /^(?:nfs\d*|cifs|smbfs|ceph)$/iu.test(options.type)
                        || typeof options.device === 'string' && /^(?::|\/\/)/u.test(options.device)
                        || typeof options.o === 'string' && /(?:^|,)addr=/u.test(options.o));
                    if (multipleMachines && record(volume) && (volume.external === true || record(volume.external)
                        || typeof volume.driver === 'string' && volume.driver !== 'local'
                        || networkDriver)) {
                        refuse(service, target, 'unsupported_storage');
                    }
                }
            }
            if (!writable) continue;
            hasDurableData = true;
            if (mount.type === 'bind' && typeof mount.source === 'string') {
                if (await input.isUnchangedManifestSource(mount.source)) {
                    warnings.push({ kind: 'writable_source', service, target });
                } else if (multipleMachines) refuse(service, target, 'writable_storage');
                if (!multipleMachines && replicas > 1) warnings.push({ kind: 'concurrent_writers', service, target, replicas });
            } else if (mount.type === 'volume') {
                if (multipleMachines) refuse(service, target, 'writable_storage');
                // Anonymous/image volumes are distinct per container; a named
                // source is the case in which replicas share writable bytes.
                if (replicas > 1 && typeof mount.source === 'string') warnings.push({ kind: 'concurrent_writers', service, target, replicas });
            }
        }
    }
    return { warnings, durableData: hasDurableData ? 'present' : 'absent' };
}

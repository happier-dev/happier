import { createHash } from 'node:crypto';
import { posix, win32 } from 'node:path';
import { gte, valid } from 'semver';
import type { DeploymentNativeComposeOriginV1, DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentEnvironmentCopyReviewV1, DeploymentStoredDefinitionInputV1 } from '@happier-dev/protocol';
import type { DeploymentMoveStorageFailureDetailsV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { WorkspaceManifestRelativePathSchema } from '@happier-dev/protocol/workspaces/manifestSchema';
import { interpolationReferences } from './nativeComposeInterpolation';
import { isNativeDefinitionRecord } from './nativePackageScripts';
import { isHomeDirPath } from '@/utils/path/expandHomeDirPath';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { parseDeploymentComposeSourceV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

/** Source syntax only. Native Compose remains the effective-model/merge owner. */
export const parseNativeComposeSource = parseDeploymentComposeSourceV1;

export type StoredComposeDefinition = Extract<DeploymentSourceIntentV1, { kind: 'stored' }>;
type StoredComposeAdmission = 'stored' | 'repository' | Readonly<{ nativeOrigin: DeploymentNativeComposeOriginV1 }>;

const composeVolumeName = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

/** A Windows drive prefix and a Compose expression can both contain colons. */
function shortComposeMountSeparator(value: string) {
    const start = /^[A-Za-z]:[\\/]/u.test(value) ? 2 : 0;
    let depth = 0;
    for (let index = start; index < value.length; index++) {
        const character = value[index];
        if (character === '$' && value[index + 1] === '$') index++;
        else if (character === '$' && value[index + 1] === '{') {
            depth++;
            index++;
        } else if (character === '}' && depth > 0) depth--;
        else if (character === ':' && depth === 0) return index;
    }
    return -1;
}

type StoredComposeMountFailure = Readonly<{
    reason: DeploymentMoveStorageFailureDetailsV1['reason'];
    target?: string | undefined;
}>;

const unresolvedMount = { reason: 'unresolved_mount' } as const;

function isStoredSourceRelativeBind(source: string): boolean {
    const relative = source.replace(/^\.[\\/]/u, '');
    return !source.includes('$') && !isHomeDirPath(source) && !win32.parse(relative).root
        && WorkspaceManifestRelativePathSchema.safeParse(relative).success;
}

function readStoredComposeMountFailure(mount: unknown): StoredComposeMountFailure | null {
    if (typeof mount === 'string') {
        // A whole mount or its mode can be substituted by native Compose.
        if (mount.includes('$')) return unresolvedMount;
        const separator = shortComposeMountSeparator(mount);
        if (separator < 0) return { reason: 'anonymous_volume', target: mount };
        const source = mount.slice(0, separator);
        const targetAndMode = mount.slice(separator + 1);
        const modeSeparator = shortComposeMountSeparator(targetAndMode);
        const target = modeSeparator < 0 ? targetAndMode : targetAndMode.slice(0, modeSeparator);
        if (!posix.isAbsolute(target) && !win32.isAbsolute(target)) return unresolvedMount;
        if (composeVolumeName.test(source) || source === '/dev/null' || isStoredSourceRelativeBind(source)) return null;
        const options = modeSeparator < 0 ? [] : targetAndMode.slice(modeSeparator + 1).split(',');
        if (options.includes('ro') && !options.includes('rw')) return null;
        return { reason: 'writable_host_bind', target };
    }
    if (!isNativeDefinitionRecord(mount)) return unresolvedMount;
    const target = typeof mount.target === 'string' ? mount.target : undefined;
    if (mount.type === 'tmpfs' || mount.type === 'npipe') return null;
    if (mount.type === 'volume') {
        if (mount.source == null || mount.source === '') return { reason: 'anonymous_volume', target };
        return typeof mount.source === 'string' && !mount.source.includes('$') ? null : unresolvedMount;
    }
    if (mount.type !== 'bind') return unresolvedMount;
    if (mount.read_only === true || mount.source === '/dev/null') return null;
    if (typeof mount.source !== 'string' || mount.source.includes('$')) return unresolvedMount;
    if (isStoredSourceRelativeBind(mount.source)) return null;
    return { reason: 'writable_host_bind', target };
}

/** Fill the gaps in the serving receipt inventory. The receipt already accounts for mutable binds within the stored source. */
export async function readStoredComposeMoveStorageFailure(document: string, services: readonly string[]): Promise<Readonly<{
    errorCode: 'deployment_move_has_local_data';
    details?: DeploymentMoveStorageFailureDetailsV1;
}> | null> {
    const refusal = { errorCode: 'deployment_move_has_local_data' } as const;
    const source = await parseNativeComposeSource(document).catch(() => null);
    if (!isNativeDefinitionRecord(source?.services)) return refusal;
    const refuseMount = (service: string, locator: string, { reason, target }: StoredComposeMountFailure) => ({
        ...refusal,
        // A literal container target can identify the mount without revealing its host path or substituted values.
        details: { service, mount: target && /^(?:\/|[A-Za-z]:[\\/])[A-Za-z0-9._/\\-]*$/u.test(target) ? target : locator, reason },
    });
    for (const name of services) {
        const service = source.services[name];
        if (!isNativeDefinitionRecord(service)) return refusal;
        const { volumes, volumes_from: inherited } = service;
        // Unless the inheritance explicitly makes every mount read-only, the receipt
        // cannot prove an external container's mounts have no writable host paths.
        if (inherited !== undefined) {
            if (!Array.isArray(inherited)) return refuseMount(name, 'volumes_from', unresolvedMount);
            const index = inherited.findIndex(entry => {
                if (typeof entry !== 'string') return true;
                const reference = entry.replace(/^container:/u, '');
                return !reference.endsWith(':ro') || !composeVolumeName.test(reference.slice(0, -3));
            });
            if (index >= 0) return refuseMount(name, `volumes_from[${index}]`, unresolvedMount);
        }
        if (volumes === undefined) continue;
        if (!Array.isArray(volumes)) return refuseMount(name, 'volumes', unresolvedMount);
        for (const [index, mount] of volumes.entries()) {
            const failure = readStoredComposeMountFailure(mount);
            if (failure) return refuseMount(name, `volumes[${index}]`, failure);
        }
    }
    return null;
}

function readWritableComposeMountSource(mount: unknown): string | undefined {
    if (typeof mount !== 'string') {
        return isNativeDefinitionRecord(mount) && mount.type === 'bind'
            && mount.read_only !== true && typeof mount.source === 'string' ? mount.source : undefined;
    }
    const separator = shortComposeMountSeparator(mount);
    if (separator < 0) return;
    const targetAndMode = mount.slice(separator + 1);
    const modeSeparator = shortComposeMountSeparator(targetAndMode);
    const options = modeSeparator < 0 ? [] : targetAndMode.slice(modeSeparator + 1).split(',');
    if (options.includes('ro') && !options.includes('rw')) return;
    return mount.slice(0, separator);
}

function isComposeHostPath(path: string) {
    return posix.isAbsolute(path) || win32.isAbsolute(path) || isHomeDirPath(path)
        || /^\.\.[\\/]/u.test(path);
}

/** Review only the Compose bytes already opened by Duplicate. */
export async function reviewComposeCopyStorage(document: string, review: DeploymentEnvironmentCopyReviewV1) {
    const source = await parseNativeComposeSource(document);
    const refusal = { ok: false, errorCode: 'copy_volume_not_isolated', error: 'copy_volume_not_isolated' } as const;
    const notices: NonNullable<DeploymentEnvironmentCopyReviewV1['storageNotices']> = [];
    const seen = new Set<string>();
    const addNotice = (service: string, setting: string) => {
        const key = `${service}:${setting}`;
        if (seen.has(key)) return;
        seen.add(key);
        notices.push({ service, setting });
    };
    if (isNativeDefinitionRecord(source.volumes)) {
        for (const [volume, entry] of Object.entries(source.volumes)) {
            if (!isNativeDefinitionRecord(entry)) continue;
            const options = entry.driver_opts;
            const bindDevice = isNativeDefinitionRecord(options) && options.type === 'none'
                && typeof options.o === 'string' && options.o.split(',').some(option => option === 'bind' || option === 'rbind')
                && typeof options.device === 'string' ? options.device : undefined;
            const references = bindDevice === undefined ? [] : [...interpolationReferences(bindDevice)];
            const hostBound = bindDevice !== undefined && references.length === 0 && isComposeHostPath(bindDevice);
            if (typeof entry.name === 'string' || entry.external === true || isNativeDefinitionRecord(entry.external) || hostBound)
                return { ...refusal, details: { volume } };
            for (const { name } of references) addNotice(volume, name);
        }
    }
    if (isNativeDefinitionRecord(source.services)) {
        for (const [service, definition] of Object.entries(source.services)) {
            if (!isNativeDefinitionRecord(definition) || !Array.isArray(definition.volumes)) continue;
            for (const mount of definition.volumes) {
                const path = readWritableComposeMountSource(mount);
                if (path === undefined) continue;
                const references = [...interpolationReferences(path)];
                if (references.length === 0 && isComposeHostPath(path)) return { ...refusal, details: { service } };
                for (const { name } of references) addNotice(service, name);
            }
        }
    }
    if (notices.length) review.storageNotices = notices;
    return undefined;
}

/** Preserve document-only pins while binding declared sidecar bytes to the same approval. */
export function storedComposeDefinitionDigest(source: Pick<StoredComposeDefinition, 'document' | 'publicFiles'>): string {
    const bytes = source.publicFiles?.length
        ? JSON.stringify({ document: source.document, publicFiles: source.publicFiles.map(({ path, content }) => ({ path, content })) })
        : source.document;
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

/** Image creation is source normalization, not an alternate stored writer or native effect. */
export async function normalizeStoredComposeDefinitionInput(input: DeploymentStoredDefinitionInputV1,
    nativeOrigin?: DeploymentNativeComposeOriginV1): Promise<StoredComposeDefinition> {
    const source = input.from === 'compose' ? input : {
        document: JSON.stringify({ services: { app: { image: input.image, expose: [String(input.port)], restart: 'unless-stopped' } } }),
        profiles: [], services: ['app'], primaryService: 'app',
    };
    return admitStoredComposeDefinition({ kind: 'stored', contentRevision: 1, document: source.document,
        composeDigest: storedComposeDefinitionDigest(source),
        profiles: source.profiles, services: source.services,
        ...('publicFiles' in source && source.publicFiles !== undefined ? { publicFiles: source.publicFiles } : {}),
        ...(source.primaryService === undefined ? {} : { primaryService: source.primaryService }),
    }, nativeOrigin === undefined ? 'stored' : { nativeOrigin });
}

/** Docker introduced inline/environment-backed configs in Compose 2.23.1. */
export async function assertStoredComposeToolSupport(document: string, composeVersion: string): Promise<void> {
    const version = valid(composeVersion.trim());
    if (version && gte(version, '2.23.1')) return;
    const source = await parseNativeComposeSource(document);
    if (isNativeDefinitionRecord(source.configs) && Object.values(source.configs).some(config =>
        isNativeDefinitionRecord(config) && (config.content !== undefined || config.environment !== undefined))) {
        throw createActionExecuteFailureError({
            ok: false,
            errorCode: 'unsupported',
            error: 'Update Docker Compose to use inline configs',
            details: { reason: 'compose_inline_config_unsupported', requiredVersion: '2.23.1' },
        });
    }
}

function needsRepository(): never {
    throw createActionExecuteFailureError({
        ok: false,
        errorCode: 'needs_repository',
        error: 'Move to a repository, then Prepare if needed',
    });
}

function assertStoredBind(source: string, adopted: boolean): void {
    // Compose resolves observed bind paths before they enter the stored definition.
    if (adopted) {
        const absolute = posix.isAbsolute(source) || win32.isAbsolute(source) && win32.parse(source).root.length > 1;
        if (!absolute || source.includes('$')) needsRepository();
        return;
    }
    // Interpolation is native-owned. Its effective bind is checked against the
    // contained release by the runtime codec; do not interpret expressions here.
    if (source.includes('$')) return;
    if (!isStoredSourceRelativeBind(source)) needsRepository();
}

/** The sole stored source-file policy, before native tools can read sidecars. */
export async function admitStoredComposeDefinition(definition: StoredComposeDefinition,
    admission: StoredComposeAdmission = 'stored'): Promise<StoredComposeDefinition> {
    if (storedComposeDefinitionDigest(definition) !== definition.composeDigest) {
        throw createActionExecuteFailureError({
            ok: false,
            errorCode: 'approval_stale',
            error: 'Stored Compose source changed',
        });
    }
    const source = await parseNativeComposeSource(definition.document);
    const adopted = typeof admission === 'object';
    const publicFiles = new Set(definition.publicFiles?.map(file => file.path));
    const admitFile = (file: unknown) => {
        if (typeof file !== 'string' || !publicFiles.has(file.replace(/^\.\//u, ''))) needsRepository();
    };
    if (source.include !== undefined) needsRepository();
    if (!isNativeDefinitionRecord(source.services)) {
        throw createActionExecuteFailureError({
            ok: false,
            errorCode: 'invalid_request',
            error: 'Compose services are required',
        });
    }
    for (const service of Object.values(source.services)) {
        if (!isNativeDefinitionRecord(service)) continue; // Native validation owns other malformed declarations.
        if (service.build != null || service.extends != null) needsRepository();
        for (const files of [service.env_file, service.label_file]) {
            if (files == null) continue;
            for (const file of Array.isArray(files) ? files : [files]) admitFile(isNativeDefinitionRecord(file) ? file.path : file);
        }
        // Moving existing source copies the declaration into Git for review. Only
        // stored execution needs to confine it to Happier's captured folder.
        for (const mount of admission !== 'repository' && Array.isArray(service.volumes) ? service.volumes : []) {
            if (isNativeDefinitionRecord(mount) && mount.type === 'bind' && typeof mount.source === 'string') assertStoredBind(mount.source, adopted);
            if (typeof mount !== 'string') continue;
            const separator = shortComposeMountSeparator(mount);
            if (separator < 0) continue; // Anonymous container volume, not a host file.
            const path = mount.slice(0, separator);
            if (!composeVolumeName.test(path)) assertStoredBind(path, adopted);
        }
    }
    for (const family of [source.configs, source.secrets]) {
        if (!isNativeDefinitionRecord(family)) continue;
        for (const config of Object.values(family)) if (isNativeDefinitionRecord(config) && config.file != null) admitFile(config.file);
    }
    return definition;
}

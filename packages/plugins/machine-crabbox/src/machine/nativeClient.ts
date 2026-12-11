import { projectMachineProvisionerActionFailure, readMachineProvisionerCredentialRefusal } from '@happier-dev/plugin-sdk/machine-provisioners';
import type { MachineProvisionerNativeCauseV1 } from '@happier-dev/plugin-sdk/machine-provisioners';
import { CrabboxLaunchV1Schema, CrabboxResourceV1Schema, type CrabboxLaunchV1, type CrabboxResourceV1 } from './schemas.js';

export type CrabboxHttp = (url: string, init: RequestInit) => Promise<Response>;
export type CrabboxObservation = Readonly<{
    resource: CrabboxResourceV1;
    state: 'pending' | 'ended' | 'unknown';
    leaseState?: 'active' | 'pending' | 'released' | 'unknown';
    cleanup: 'confirmed' | 'pending' | 'unknown';
    expiresAt?: number;
    idleTimeoutSeconds?: number;
    nativeCause?: MachineProvisionerNativeCauseV1;
}>;
export type CrabboxAcquireResult = Readonly<{
    status: 'allocated' | 'unknown' | 'refused';
    resource: CrabboxResourceV1;
    observation?: CrabboxObservation;
    code?: string;
    nativeCause?: MachineProvisionerNativeCauseV1;
}>;

export class CrabboxNativeError extends Error {
    constructor(readonly code: 'native_identity_mismatch' | 'native_response_invalid' | 'native_connection_invalid' | 'native_route_unavailable' | 'native_lease_ended' | 'native_transport_unknown' | 'native_not_ready' | 'credential_unavailable', readonly nativeCause?: MachineProvisionerNativeCauseV1) {
        super(code);
        this.name = 'CrabboxNativeError';
    }
}

// External v0.71.0 CoordinatorLease decoding projects only consumed fields.
// Native labels, providerMetadata, SSH addresses and auth never enter public facts.
type CoordinatorLease = Readonly<{
    id: string;
    provider: string;
    org: string;
    state: string;
    keep?: boolean;
    cloudID?: string;
    serverID?: number;
    host?: string;
    sshUser?: string;
    sshPort?: string;
    sshHostKey?: string;
    providerAccessExpiresAt?: string;
    checkpointID?: string;
    tailscale?: unknown;
    expiresAt?: string;
    idleTimeoutSeconds?: number;
    cleanupStatus?: string;
    cleanupCompletedAt?: string;
    cleanupError?: string;
    cleanupRetryAt?: string;
    releaseDeletesServer?: boolean;
}>;

type CheckpointUseClaimResponse = Readonly<{
    claim: string;
    checkpoint: Readonly<{
        id: string;
        provider: string;
        image: Readonly<{ id: string; kind: string }>;
    }>;
}>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCoordinatorLease(value: unknown): CoordinatorLease | null {
    if (!isPlainRecord(value)) return null;
    if (typeof value.id !== 'string' || typeof value.provider !== 'string'
        || typeof value.org !== 'string' || typeof value.state !== 'string') return null;
    if (value.keep !== undefined && typeof value.keep !== 'boolean') return null;
    if (value.cloudID !== undefined && typeof value.cloudID !== 'string') return null;
    if (value.serverID !== undefined && (typeof value.serverID !== 'number' || !Number.isFinite(value.serverID))) return null;
    if (value.host !== undefined && typeof value.host !== 'string') return null;
    if (value.sshUser !== undefined && typeof value.sshUser !== 'string') return null;
    if (value.sshPort !== undefined && typeof value.sshPort !== 'string') return null;
    if (value.sshHostKey !== undefined && typeof value.sshHostKey !== 'string') return null;
    if (value.providerAccessExpiresAt !== undefined && typeof value.providerAccessExpiresAt !== 'string') return null;
    if (value.checkpointID !== undefined && typeof value.checkpointID !== 'string') return null;
    if (value.expiresAt !== undefined && typeof value.expiresAt !== 'string') return null;
    if (value.idleTimeoutSeconds !== undefined
        && (typeof value.idleTimeoutSeconds !== 'number' || !Number.isSafeInteger(value.idleTimeoutSeconds) || value.idleTimeoutSeconds < 0)) return null;
    if (value.cleanupStatus !== undefined && typeof value.cleanupStatus !== 'string') return null;
    if (value.cleanupCompletedAt !== undefined && typeof value.cleanupCompletedAt !== 'string') return null;
    if (value.cleanupError !== undefined && typeof value.cleanupError !== 'string') return null;
    if (value.cleanupRetryAt !== undefined && typeof value.cleanupRetryAt !== 'string') return null;
    if (value.releaseDeletesServer !== undefined && typeof value.releaseDeletesServer !== 'boolean') return null;
    return {
        id: value.id,
        provider: value.provider,
        org: value.org,
        state: value.state,
        ...(value.keep !== undefined ? { keep: value.keep } : {}),
        ...(value.cloudID !== undefined ? { cloudID: value.cloudID } : {}),
        ...(value.serverID !== undefined ? { serverID: value.serverID } : {}),
        ...(value.host !== undefined ? { host: value.host } : {}),
        ...(value.sshUser !== undefined ? { sshUser: value.sshUser } : {}),
        ...(value.sshPort !== undefined ? { sshPort: value.sshPort } : {}),
        ...(value.sshHostKey !== undefined ? { sshHostKey: value.sshHostKey } : {}),
        ...(value.providerAccessExpiresAt !== undefined ? { providerAccessExpiresAt: value.providerAccessExpiresAt } : {}),
        ...(value.checkpointID !== undefined ? { checkpointID: value.checkpointID } : {}),
        ...(value.tailscale !== undefined ? { tailscale: value.tailscale } : {}),
        ...(value.expiresAt !== undefined ? { expiresAt: value.expiresAt } : {}),
        ...(value.idleTimeoutSeconds !== undefined ? { idleTimeoutSeconds: value.idleTimeoutSeconds } : {}),
        ...(value.cleanupStatus !== undefined ? { cleanupStatus: value.cleanupStatus } : {}),
        ...(value.cleanupCompletedAt !== undefined ? { cleanupCompletedAt: value.cleanupCompletedAt } : {}),
        ...(value.cleanupError !== undefined ? { cleanupError: value.cleanupError } : {}),
        ...(value.cleanupRetryAt !== undefined ? { cleanupRetryAt: value.cleanupRetryAt } : {}),
        ...(value.releaseDeletesServer !== undefined ? { releaseDeletesServer: value.releaseDeletesServer } : {}),
    };
}

function parseCheckpointUseClaimResponse(value: unknown): CheckpointUseClaimResponse | null {
    if (!isPlainRecord(value) || typeof value.claim !== 'string' || !isPlainRecord(value.checkpoint)) return null;
    const cp = value.checkpoint;
    if (typeof cp.id !== 'string' || typeof cp.provider !== 'string' || !isPlainRecord(cp.image)) return null;
    if (typeof cp.image.id !== 'string' || typeof cp.image.kind !== 'string') return null;
    return {
        claim: value.claim,
        checkpoint: { id: cp.id, provider: cp.provider, image: { id: cp.image.id, kind: cp.image.kind } },
    };
}

function parseConflictErrorResponse(value: unknown): Readonly<{ error: string }> | null {
    if (!isPlainRecord(value) || typeof value.error !== 'string') return null;
    return { error: value.error };
}

function parseCoordinatorLeaseEnvelope(value: unknown): Readonly<{ lease: CoordinatorLease }> | null {
    if (!isPlainRecord(value)) return null;
    const lease = parseCoordinatorLease(value.lease);
    return lease ? { lease } : null;
}

function timestamp(value: string | undefined): number | undefined {
    if (!value) return undefined;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
}

function observe(resource: CrabboxResourceV1, lease: CoordinatorLease): CrabboxObservation {
    const instanceId = lease.cloudID || (lease.serverID ? String(lease.serverID) : undefined);
    if (resource.nativeInstanceId && instanceId !== resource.nativeInstanceId) throw new CrabboxNativeError('native_identity_mismatch');
    const completedAt = timestamp(lease.cleanupCompletedAt);
    // v0.71.0 docs/commands/inspect.md: released alone is not native absence.
    const confirmed = lease.state === 'released' && lease.cleanupStatus === 'complete' && completedAt !== undefined
        && !lease.cleanupError && !lease.cleanupRetryAt && lease.releaseDeletesServer !== false
        && !lease.host && lease.tailscale === undefined && lease.sshHostKey === undefined && lease.providerAccessExpiresAt === undefined;
    const state = lease.state === 'released' && confirmed ? 'ended'
        : ['pending', 'provisioning', 'creating'].includes(lease.state) ? 'pending' : 'unknown';
    const leaseState = lease.state === 'active' ? 'active' : lease.state === 'released' ? 'released'
        : ['pending', 'provisioning', 'creating'].includes(lease.state) ? 'pending' : 'unknown';
    return {
        resource: { ...resource, ...(instanceId ? { nativeInstanceId: instanceId } : {}) },
        state, leaseState, cleanup: confirmed ? 'confirmed' : lease.cleanupStatus === 'pending' ? 'pending' : 'unknown',
        ...(timestamp(lease.expiresAt) === undefined ? {} : { expiresAt: timestamp(lease.expiresAt) }),
        ...(lease.idleTimeoutSeconds === undefined ? {} : { idleTimeoutSeconds: lease.idleTimeoutSeconds }),
    };
}

export function observeCrabboxCoordinatorLease(resource: CrabboxResourceV1, rawLease: unknown): CrabboxObservation | undefined {
    const parsed = parseCoordinatorLease(rawLease);
    return parsed ? observe(resource, parsed) : undefined;
}

export class CrabboxCoordinatorClient {
    private readonly endpoint: URL;
    constructor(private readonly connection: Readonly<{ endpoint: string; token: string; namespace: string }>, private readonly http: CrabboxHttp = fetch) {
        try {
            this.endpoint = new URL(connection.endpoint);
            // The native client supports explicit HTTP local coordinator routes.
            // Destination/credential admission belongs to the prepared connection owner.
            if (!['https:', 'http:'].includes(this.endpoint.protocol) || this.endpoint.username || this.endpoint.password || this.endpoint.search || this.endpoint.hash
                || !connection.namespace || !connection.token || /[\r\n]/.test(connection.namespace + connection.token)) throw new Error();
        } catch { throw new CrabboxNativeError('native_connection_invalid'); }
    }

    async acquire(launch: CrabboxLaunchV1, resource: CrabboxResourceV1, sshPublicKey: string, signal?: AbortSignal): Promise<CrabboxAcquireResult> {
        launch = CrabboxLaunchV1Schema.parse(launch);
        this.assertResource(resource);
        if (launch.transport !== resource.transport || launch.namespace !== resource.namespace || launch.backendId !== resource.backendId
            || resource.nativeInstanceId) throw new CrabboxNativeError('native_identity_mismatch');
        // These coordinator SSH backends use fixed native admission. Local
        // containers and Blacksmith retain their separate native CLI routes.
        if (launch.backendId === 'local-container' || launch.backendId === 'blacksmith-testbox') return { status: 'refused', resource, code: 'native_route_unavailable', nativeCause: { localCause: 'native_route_unavailable' } };
        // Host custody currently emits RSA; native SSH also accepts Ed25519.
        // This is only the public half. Private key material stays with the host.
        if (!/^(?:ssh-rsa|ssh-ed25519) [A-Za-z0-9+/]+={0,2}(?: [^\r\n]*)?$/.test(sshPublicKey)) throw new CrabboxNativeError('native_response_invalid');
        const imageFields = launch.backendId === 'aws' ? { awsAMI: launch.nativeImageId }
            : launch.backendId === 'gcp' ? { gcpImage: launch.nativeImageId, gcpProject: launch.gcpProject, gcpZone: launch.gcpZone }
                : { image: launch.nativeImageId, location: launch.location };
        try {
            let checkpointUseClaim: string | undefined;
            const checkpointID = 'nativeCheckpointId' in launch ? launch.nativeCheckpointId : undefined;
            if (checkpointID) {
                // Fixed-id recovery reads first. It must not open another use
                // claim after a lost native allocation acknowledgement.
                const existing = await this.request(resource, 'GET', undefined, signal, '', true);
                if (existing === undefined) return { status: 'unknown', resource, code: 'native_transport_unknown' };
                if (existing) {
                    if (existing.checkpointID !== checkpointID) throw new CrabboxNativeError('native_identity_mismatch');
                    if (existing.state === 'released') return { status: 'refused', resource, code: 'native_lease_ended' };
                    if (existing.keep !== true) return { status: 'unknown', resource, code: 'native_retention_unconfirmed' };
                    const observation = observe(resource, existing);
                    return { status: 'allocated', resource: observation.resource, observation };
                }
                const response = await this.send(resource, 'POST', `/v1/checkpoints/${encodeURIComponent(checkpointID)}/use`, { action: 'begin' }, signal);
                if (!response?.ok) throw new CrabboxNativeError(readMachineProvisionerCredentialRefusal(response?.status) ?? 'native_transport_unknown');
                const claim = parseCheckpointUseClaimResponse(await response.json());
                if (!claim || !claim.claim || claim.checkpoint.id !== checkpointID
                    || claim.checkpoint.provider !== launch.backendId || claim.checkpoint.image.id !== launch.nativeImageId
                    || claim.checkpoint.image.kind !== (launch.backendId === 'aws' ? 'aws-ami' : 'gcp-machine-image'))
                    throw new CrabboxNativeError('native_identity_mismatch');
                checkpointUseClaim = claim.claim;
            }
            const selectedImage = checkpointID ? launch.backendId === 'aws' ? { awsAMI: launch.nativeImageId }
                : { gcpMachineImage: launch.nativeImageId, ...('gcpProject' in launch ? { gcpProject: launch.gcpProject, gcpZone: launch.gcpZone } : {}) } : imageFields;
            const lease = await this.request(resource, 'PUT', {
                leaseID: resource.leaseId, provider: resource.backendId, target: launch.target,
                ...selectedImage, serverType: launch.nativeSizeId, serverTypeExplicit: true,
                ...(checkpointID ? { checkpointID, checkpointUseClaim } : {}),
                ttlSeconds: launch.ttlSeconds, idleTimeoutSeconds: launch.idleTimeoutSeconds,
                sshPublicKey, keep: true,
            }, signal, checkpointID ? '/from-checkpoint' : '');
            if (!lease) return { status: 'unknown', resource, code: 'native_transport_unknown' };
            if (checkpointID && lease.checkpointID !== checkpointID) throw new CrabboxNativeError('native_identity_mismatch');
            if (lease.state === 'released') return { status: 'refused', resource, code: 'native_lease_ended', nativeCause: { localCause: 'native_lease_ended' } };
            if (lease.keep !== true) return { status: 'unknown', resource, code: 'native_retention_unconfirmed' };
            const observation = observe(resource, lease);
            return { status: 'allocated', resource: observation.resource, observation };
        } catch (error) {
            return projectMachineProvisionerActionFailure(error, () => ({ status: error instanceof CrabboxNativeError && (error.code === 'native_lease_ended' || error.code === 'credential_unavailable') ? 'refused' : 'unknown', resource,
                code: error instanceof CrabboxNativeError ? error.code : 'native_transport_unknown',
                ...(error instanceof CrabboxNativeError && error.nativeCause ? { nativeCause: error.nativeCause } : {}) }));
        }
    }
    async inspect(resource: CrabboxResourceV1, signal?: AbortSignal): Promise<CrabboxObservation> {
        try {
            const lease = await this.request(resource, 'GET', undefined, signal);
            return lease ? observe(resource, lease) : { resource, state: 'unknown', cleanup: 'unknown' };
        } catch (error) {
            if (!(error instanceof CrabboxNativeError) || !error.nativeCause) throw error;
            return { resource, state: 'unknown', cleanup: 'unknown', nativeCause: error.nativeCause };
        }
    }
    async destroy(resource: CrabboxResourceV1, signal?: AbortSignal, knownBefore?: CrabboxObservation): Promise<CrabboxObservation> {
        let before = knownBefore;
        if (!before) {
            const current = await this.request(resource, 'GET', undefined, signal);
            if (!current) return { resource, state: 'unknown', cleanup: 'unknown' };
            before = observe(resource, current);
        }
        if (before.cleanup === 'confirmed') return before;
        const lease = await this.request(before.resource, 'POST', { delete: true, expectedProvider: resource.backendId }, signal);
        return lease ? observe(before.resource, lease) : { resource: before.resource, state: 'unknown', cleanup: 'unknown' };
    }
    async privateSshEndpoint(resource: CrabboxResourceV1, signal?: AbortSignal): Promise<Readonly<{ host: string; port: number; user: string; hostKey: string }> | undefined> {
        const lease = await this.request(resource, 'GET', undefined, signal);
        if (!lease) return undefined;
        const observed = observe(resource, lease);
        if (observed.leaseState === 'pending') throw new CrabboxNativeError('native_not_ready');
        if (lease.state === 'released') throw new CrabboxNativeError('native_lease_ended', { localCause: 'native_lease_ended' });
        if (lease.state !== 'active') return undefined;
        if (!lease.host || !lease.sshUser || !lease.sshHostKey || !lease.sshPort) throw new CrabboxNativeError('native_not_ready');
        const port = Number(lease.sshPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CrabboxNativeError('native_connection_invalid');
        return { host: lease.host, port, user: lease.sshUser, hostKey: lease.sshHostKey };
    }

    private assertResource(resource: CrabboxResourceV1): void {
        CrabboxResourceV1Schema.parse(resource);
        if (resource.transport !== 'coordinator' || resource.namespace !== this.connection.namespace) throw new CrabboxNativeError('native_identity_mismatch');
    }

    private async send(resource: CrabboxResourceV1, method: 'GET' | 'PUT' | 'POST', path: string,
        body: unknown, signal: AbortSignal | undefined): Promise<Response | undefined> {
        this.assertResource(resource);
        if (signal?.aborted) return undefined;
        try {
            return await this.http(this.endpoint.toString().replace(/\/+$/, '') + path, {
                method, signal, redirect: 'error',
                headers: { Authorization: `Bearer ${this.connection.token}`, 'X-Crabbox-Org': resource.namespace, 'Content-Type': 'application/json',
                    ...(method === 'PUT' ? { Prefer: 'respond-async' } : {}) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
        } catch (error) {
          const transportFailure = (): Response | undefined => { return undefined; };
          return projectMachineProvisionerActionFailure(error, transportFailure);
        }
    }

    private async request(resource: CrabboxResourceV1, method: 'GET' | 'PUT' | 'POST', body: unknown,
        signal: AbortSignal | undefined, suffix = '', missingOkay = false): Promise<CoordinatorLease | null | undefined> {
        const path = `/v1/leases/${encodeURIComponent(resource.leaseId)}${method === 'POST' ? '/release' : suffix}`;
        const response = await this.send(resource, method, path, body, signal);
        if (!response) return undefined;
        if (missingOkay && response.status === 404) return null;
        if (!response.ok) {
            if (method === 'PUT' && response.status === 409) {
                const rejection = parseConflictErrorResponse(await response.json().catch(() => undefined));
                if (rejection && rejection.error === 'fixed_lease_terminal') throw new CrabboxNativeError('native_lease_ended', { localCause: 'native_lease_ended' });
            }
            throw new CrabboxNativeError(readMachineProvisionerCredentialRefusal(response.status) ?? 'native_transport_unknown', {
                httpStatusClass: response.status >= 500 ? '5xx' : response.status >= 400 ? '4xx' : response.status >= 300 ? '3xx' : 'other',
            });
        }
        let decoded: unknown;
        try { decoded = await response.json(); } catch { throw new CrabboxNativeError('native_response_invalid'); }
        const result = parseCoordinatorLeaseEnvelope(decoded);
        if (!result) throw new CrabboxNativeError('native_response_invalid');
        const lease = result.lease;
        if (lease.id !== resource.leaseId || lease.provider !== resource.backendId || lease.org !== resource.namespace) throw new CrabboxNativeError('native_identity_mismatch');
        return lease;
    }
}

import { environmentSecretBindingIdentityV1, type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { parseDeploymentComposeSourceV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { LocalServiceEndpointV1Schema } from '@happier-dev/protocol/local/services/inventory/v1';
import { projectDeploymentConfigurePreflightV1, type DeploymentConfigureDraftV1 } from '@happier-dev/protocol/deployments/deploymentPublishPreparationV1';
import { ProjectDefinitionInspectOutputSchema, type ProjectDefinitionWorkspace } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import type { MachineServicesListInputV1 } from '@happier-dev/protocol/actions/specs/machine/services';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export { projectDeploymentConfigurePreflightV1 } from '@happier-dev/protocol/deployments/deploymentPublishPreparationV1';

/** One finite Configure/recognized-repository read. Inspection stays with projects.inspect;
 * invalid authoring text never requests native work or masquerades as availability. */
export async function readDeploymentPreparationFacts(lifetime: ServerAccountScopeLifetime,
    input: Readonly<{ configure: DeploymentConfigureDraftV1; workspace?: ProjectDefinitionWorkspace }>,
    options: Readonly<{ signal: AbortSignal }>) {
    const configurePreflight = projectDeploymentConfigurePreflightV1(input.configure);
    const stale = () => ({ ok: false as const, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
    options.signal.throwIfAborted();
    if (!lifetime.isCurrent()) return stale();
    if (!input.workspace) return { ok: true as const, configurePreflight, repository: { status: 'notInspected' as const } };
    const { createFrontDoorActionExecute } = await import('@/sync/ops/actions/frontDoorRuntimeActionExecutor');
    options.signal.throwIfAborted();
    if (!lifetime.isCurrent()) return stale();
    const result = await createFrontDoorActionExecute()('projects.inspect', { workspace: input.workspace, read: { kind: 'applications' } },
        { surface: 'ui', serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId, signal: options.signal });
    options.signal.throwIfAborted();
    if (!lifetime.isCurrent()) return stale();
    if (!result.ok) return result;
    const parsed = ProjectDefinitionInspectOutputSchema.safeParse(result.result);
    if (!parsed.success) return { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    const detection = parsed.data.detection;
    return { ok: true as const, configurePreflight, repository: {
        status: detection.applications === undefined ? 'notReported' as const : 'observed' as const,
        applications: detection.applications ?? [], coverage: detection.coverage, diagnostics: detection.diagnostics,
        rootFiles: detection.rootFiles, environmentExample: detection.environmentExample, healthPath: detection.healthPath,
        staticOutputDirectory: detection.staticOutputDirectory,
    } };
}

export type DeploymentPromotionBindingGap = Readonly<{ name: string; phase: 'build' | 'runtime'; secret: boolean }>;

/** Advisory P42 variable identities only; values and secret references never leave this projection. */
export function projectDeploymentPromotionBindingGaps(
    source: readonly EnvironmentSecretBindingV1[], destination: readonly EnvironmentSecretBindingV1[],
): readonly DeploymentPromotionBindingGap[] {
    const present = new Set(destination.map(environmentSecretBindingIdentityV1));
    return source.flatMap(binding => binding.purpose === 'variable' && !present.has(environmentSecretBindingIdentityV1(binding))
        ? [{ name: binding.name, phase: binding.phase, secret: binding.source.kind === 'secret' }] : []);
}

export type DeploymentDeclaredAddInputs = Readonly<{
    services: ReadonlyArray<Readonly<{ service: string; name: string | null; ports: ReadonlyArray<string | number | Readonly<{
        target: string | number | null; published: string | number | null; bindAddress: string | null; protocol: string | null;
    }>> }>>;
    /** Literal names and numeric published ports (short- and long-form, without interpolation or ranges). */
    query: NonNullable<MachineServicesListInputV1['preflight']>;
    /** Native effective ports and runtime names settle only after first start. */
    unresolved: true;
}>;

function readLiteralComposePort(value: unknown): number | null {
    const port = LocalServiceEndpointV1Schema.shape.port.safeParse(
        typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : value,
    );
    return port.success ? port.data : null;
}

/** Literal numeric published host port from Compose short syntax (`HOST:CONTAINER`, `IP:HOST:CONTAINER`, `[IPV6]:HOST:CONTAINER[/proto]`). */
function readLiteralShortPublishedPort(value: string): number | null {
    const trimmed = value.trim();
    if (!trimmed || trimmed.includes('$')) return null;
    const withoutProtocol = trimmed.replace(/\/(?:tcp|udp|sctp)$/iu, '');
    const withoutIpv6 = withoutProtocol.startsWith('[')
        ? withoutProtocol.replace(/^\[[^\]]+\]:/u, '')
        : withoutProtocol;
    const parts = withoutIpv6.split(':');
    const candidate = parts.length === 2 ? parts[0] : parts.length === 3 ? parts[1] : null;
    const container = parts.length >= 2 ? parts[parts.length - 1] : null;
    if (!container || !/^\d+$/u.test(container)) return null;
    return readLiteralComposePort(candidate);
}

export async function readDeploymentAddDeclaredInputs(
    document: string,
    services: readonly string[],
    existingServices: readonly string[] = [],
): Promise<DeploymentDeclaredAddInputs> {
    const source = await parseDeploymentComposeSourceV1(document);
    const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
    const scalar = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? value : null;
    const text = (value: unknown) => typeof value === 'string' ? value : null;
    const declarations = record(source.services) ? source.services : {};
    const published = new Set<number>();
    const nativeTcpPorts = new Set<number>();
    const names = new Set<string>();
    // Compose uses an empty selector for all services. An Add to an existing Environment reviews only new services.
    const existing = new Set(existingServices);
    const selected = (services.length ? services : Object.keys(declarations)).filter(service => !existing.has(service)).map(service => {
        const declaration = declarations[service];
        const value = record(declaration) ? declaration : {};
        const ports: DeploymentDeclaredAddInputs['services'][number]['ports'][number][] = [];
        for (const port of Array.isArray(value.ports) ? value.ports : []) {
            if (typeof port === 'string' || typeof port === 'number') {
                if (typeof port === 'string') {
                    const literal = readLiteralShortPublishedPort(port);
                    if (literal !== null) {
                        published.add(literal);
                        if (!/\/(?:udp|sctp)$/iu.test(port.trim())) nativeTcpPorts.add(literal);
                    }
                }
                ports.push(port);
                continue;
            }
            if (!record(port)) continue;
            const literal = readLiteralComposePort(port.published);
            if (literal !== null) {
                published.add(literal);
                const protocol = text(port.protocol);
                if (protocol === null || protocol.toLowerCase() === 'tcp') nativeTcpPorts.add(literal);
            }
            ports.push({ target: scalar(port.target), published: scalar(port.published),
                bindAddress: text(port.host_ip), protocol: text(port.protocol) });
        }
        const name = text(value.container_name);
        if (name && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(name)) names.add(name);
        return { service, name, ports };
    });
    return { services: selected, query: { ports: [...published], nativeNames: [],
        ...(published.size !== nativeTcpPorts.size ? { nativeTcpPorts: [...nativeTcpPorts] } : {}),
        ...(names.size > 0 ? { displayNames: [...names] } : {}) }, unresolved: true };
}

/**
 * The services a Compose document declares, and the container ports each one declares: its `expose` entries and the
 * container side of its `ports`. Literal numbers only; an interpolated, ranged or unreadable entry declares nothing.
 */
export async function readDeploymentComposeServiceFacts(document: string): Promise<Readonly<{
    services: readonly string[];
    containerPorts: ReadonlyArray<Readonly<{ service: string; containerPort: number }>>;
    serviceImages: ReadonlyMap<string, string>;
    tcpContainerPorts: ReadonlyMap<string, readonly number[]>;
}>> {
    const source = await parseDeploymentComposeSourceV1(document);
    const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
    const declarations = record(source.services) ? source.services : {};
    const serviceImages = new Map<string, string>();
    const tcpContainerPorts = new Map<string, readonly number[]>();
    const containerPorts = Object.entries(declarations).flatMap(([service, declaration]) => {
        if (!record(declaration)) return [];
        if (typeof declaration.image === 'string') serviceImages.set(service, declaration.image);
        const entries = [...(Array.isArray(declaration.expose) ? declaration.expose : []),
            ...(Array.isArray(declaration.ports) ? declaration.ports : [])];
        const ports = new Set<number>();
        const tcp = new Set<number>();
        for (const entry of entries) {
            const target = record(entry) ? entry.target : entry;
            const containerPort = readLiteralComposePort(typeof target === 'string' ? target.split('/')[0]!.split(':').at(-1) : target);
            if (containerPort === null) continue;
            ports.add(containerPort);
            const protocol = record(entry) ? entry.protocol : typeof entry === 'string' ? entry.split('/')[1] : undefined;
            if (protocol === undefined || protocol === 'tcp') tcp.add(containerPort);
        }
        if (tcp.size > 0) tcpContainerPorts.set(service, [...tcp]);
        return [...ports].map(containerPort => ({ service, containerPort }));
    });
    return { services: Object.keys(declarations), containerPorts, serviceImages, tcpContainerPorts };
}

import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { readImageDatabaseEngine, type DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { isMap, isSeq, parseDocument } from 'yaml';
import { DeploymentEnvironmentContentPatchV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentPatchV1';
import { DeploymentServiceExportV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import type { readDeploymentComposeServiceFacts } from './deploymentPreflightWarnings';
import { isPrivateServiceExport } from './privateServiceExportFacts';
import { storedComposeDocumentText } from './storedComposeDocumentText';

export { isPrivateServiceExport };

/** How other Machines reach the shared service: Happier's own network, or a network this Machine joined. */
export type PrivateServiceExportReach =
  | Readonly<{ kind: 'happierNetwork' }>
  | Readonly<{ kind: 'privateNetwork'; privateNetwork: string; hostAddress: string }>;

export type PrivateServiceExportSelection = Readonly<{
  key: string; service: string; containerPort: number; scheme: string; hostPort?: number; reach: PrivateServiceExportReach;
}>;

type StoredDefinition = Extract<DeploymentEnvironmentContentV1['definition'], { kind: 'stored' }>;
type ServiceExport = NonNullable<NonNullable<DeploymentEnvironmentContentV1['ownServer']>['serviceExports']>[number];

export type PrivateServiceExportAuthoring =
  | Readonly<{ kind: 'ready'; source: 'stored'; machineIds: readonly string[] }>
  | Readonly<{ kind: 'ready'; source: 'repository'; machineIds: readonly string[]; ref: string; composePath: string }>
  | Readonly<{ kind: 'unavailable'; reason: 'platformTarget' | 'readOnly' | 'repository' | 'railpack' | 'unsupported' | 'machineMissing' | 'multipleMachines' }>;

export type PrivateServiceExportRepositoryUpdate = Readonly<{
  ref: string;
  composePath: string;
  service: string;
  containerPort: number;
  hostAddress: string;
  hostPort?: number;
}>;

export type PrivateServiceExportAuthoringResult = Readonly<{
  patch: ReturnType<typeof DeploymentEnvironmentContentPatchV1Schema.parse>;
  authoredExport: ServiceExport;
  repositoryUpdate?: PrivateServiceExportRepositoryUpdate;
}>;

/** Authoring consumes the caller's edit decision; network observations belong to the editor. */
export function privateServiceExportAuthoring(
  detail: DeploymentEnvironmentReadDetailV1,
  canEdit: boolean,
): PrivateServiceExportAuthoring {
  // Private sharing publishes a Compose service from a Machine; a platform Environment has none to share.
  if (detail.runtimeTargetLink?.source.kind === 'plugin') return { kind: 'unavailable', reason: 'platformTarget' };
  if (!canEdit || !detail.content) return { kind: 'unavailable', reason: 'readOnly' };
  if (detail.content.ownServer?.serviceExports?.some(entry => !isPrivateServiceExport(entry))) {
    return { kind: 'unavailable', reason: 'unsupported' };
  }
  const runtime = detail.runtimeTargetLink;
  if (detail.content.definition.kind === 'repository') {
    // Railpack builds the app from its code: there is no Compose file to publish a service in.
    if (detail.content.definition.railpack) return { kind: 'unavailable', reason: 'railpack' };
    if (runtime === undefined && detail.environment.runtimeTargetLinkId !== undefined) {
      return { kind: 'unavailable', reason: 'repository' };
    }
    if (runtime?.source.kind !== 'host' || runtime.machines.length === 0) {
      return { kind: 'unavailable', reason: 'machineMissing' };
    }
    if (runtime.machines.length > 1) return { kind: 'unavailable', reason: 'multipleMachines' };
    return {
      kind: 'ready',
      source: 'repository',
      machineIds: runtime.machines,
      ref: detail.content.definition.ref ?? 'main',
      composePath: detail.content.definition.compose?.path ?? 'compose.yaml',
    };
  }
  if (detail.content.definition.kind !== 'stored') return { kind: 'unavailable', reason: 'repository' };
  if (runtime?.source.kind !== 'host' || runtime.machines.length === 0) {
    return { kind: 'unavailable', reason: 'machineMissing' };
  }
  if (runtime.machines.length > 1) return { kind: 'unavailable', reason: 'multipleMachines' };
  return { kind: 'ready', source: 'stored', machineIds: runtime.machines };
}

const invalid = (): never => { throw Object.assign(new Error('invalid_parameters'), { code: 'invalid_parameters' }); };

export function listPrivateServiceExportServices(content: DeploymentEnvironmentContentV1): readonly string[] {
  if (content.definition.kind !== 'stored') return [];
  const document = parseDocument(content.definition.document, { merge: true });
  const services = document.get('services', true);
  if (document.errors.length || !isMap(services)) return [];
  const selected = content.definition.services;
  return services.items.map(item => String(item.key)).filter(name => !selected.length || selected.includes(name));
}

const DATABASE_CONNECTION_SCHEMES = new Map([
  ['postgres', 'postgres'], ['mysql', 'mysql'], ['mariadb', 'mysql'], ['mongo', 'mongodb'], ['redis', 'redis'],
]);
const HTTP_IMAGES = new Set(['nginx', 'httpd', 'caddy']);
const CONVENTIONAL_TCP_SCHEMES = new Map([
  [80, 'http'], [443, 'https'], [3306, 'mysql'], [5432, 'postgres'], [6379, 'redis'], [27017, 'mongodb'],
]);

/** Infer only from declared service facts. An unknown scheme stays editable. */
export function readPrivateServiceSharingScheme(content: DeploymentEnvironmentContentV1, service: string, port: number,
  compose: Awaited<ReturnType<typeof readDeploymentComposeServiceFacts>> | null): string | null {
  const engine = content.template?.data?.find(entry => entry.service === service)?.engine;
  if (engine) return DATABASE_CONNECTION_SCHEMES.get(engine) ?? null;
  const image = compose?.serviceImages.get(service);
  if (image) {
    const database = DATABASE_CONNECTION_SCHEMES.get(readImageDatabaseEngine(image) ?? '');
    if (database) return database;
    const official = /^(?:(?:docker\.io\/|index\.docker\.io\/)?library\/)?([a-z0-9_-]+)(?::[^@/]+)?(?:@[^/]+)?$/u.exec(image)?.[1];
    if (official && HTTP_IMAGES.has(official) && port !== 443) return 'http';
  }
  return compose?.tcpContainerPorts.get(service)?.includes(port) ? CONVENTIONAL_TCP_SCHEMES.get(port) ?? null : null;
}

function readPublication(value: unknown): Readonly<{ target: number; protocol: string; hostAddress: string | null }> {
  if (typeof value === 'number' || typeof value === 'string') {
    const [ports, protocol = 'tcp'] = String(value).split('/');
    const parts = ports?.split(':') ?? [];
    const target = Number(parts.pop());
    if (!Number.isInteger(target)) return invalid();
    parts.pop(); // Published port, if supplied.
    return { target, protocol, hostAddress: parts.join(':').replace(/^\[|\]$/gu, '') || null };
  }
  if (!value || typeof value !== 'object' || !('target' in value)) return invalid();
  const target = Number(value.target);
  if (!Number.isInteger(target)) return invalid();
  return { target, protocol: 'protocol' in value && typeof value.protocol === 'string' ? value.protocol : 'tcp',
    hostAddress: 'host_ip' in value && typeof value.host_ip === 'string' ? value.host_ip : null };
}

function privateExport(entry: ServiceExport) {
  const { key, service, containerPort, scheme } = entry;
  if (entry.transport?.kind === 'iroh' && entry.exposure === 'loopback') {
    return { key, service, containerPort, scheme, exposure: 'loopback' as const, transport: { kind: 'iroh' as const } };
  }
  if (entry.exposure !== 'privateNetwork' || !entry.privateNetwork) return invalid();
  return { ...entry, exposure: 'privateNetwork' as const, privateNetwork: entry.privateNetwork };
}

function storedDefinition(content: DeploymentEnvironmentContentV1): StoredDefinition {
  const definition = content.definition;
  if (definition.kind !== 'stored') throw Object.assign(new Error('needs_repository'), { code: 'needs_repository' });
  return definition;
}

function privateServiceExportPatch(definition: StoredDefinition, document: string, serviceExports: ServiceExport[]) {
  const patch = {
    definition: { from: 'compose' as const, document, profiles: definition.profiles, services: definition.services,
      ...(definition.primaryService ? { primaryService: definition.primaryService } : {}),
      ...(definition.publicFiles ? { publicFiles: definition.publicFiles } : {}) },
    ownServer: { serviceExports },
  };
  DeploymentEnvironmentContentPatchV1Schema.parse(patch);
  return patch;
}

function appendPrivateServiceExport(content: DeploymentEnvironmentContentV1, selection: PrivateServiceExportSelection) {
  const { reach } = selection;
  const serviceExports = (content.ownServer?.serviceExports ?? []).filter(entry => entry.key !== selection.key).map(privateExport);
  const shared = { key: selection.key, service: selection.service, containerPort: selection.containerPort, scheme: selection.scheme };
  if (serviceExports.some(entry => entry.service === shared.service && entry.containerPort === shared.containerPort
    && (reach.kind === 'happierNetwork' ? entry.exposure !== 'loopback'
      : entry.exposure !== 'privateNetwork' || entry.privateNetwork !== reach.privateNetwork))) return invalid();
  const authoredExport: ServiceExport = reach.kind === 'happierNetwork'
    ? { ...shared, exposure: 'loopback', transport: { kind: 'iroh' } }
    : { ...shared, exposure: 'privateNetwork', privateNetwork: reach.privateNetwork };
  return { serviceExports: [...serviceExports, authoredExport], authoredExport };
}

function buildStoredPrivateServiceExportAuthoring(content: DeploymentEnvironmentContentV1, selection: PrivateServiceExportSelection) {
  const definition = storedDefinition(content);
  const { hostPort, reach } = selection;
  if (hostPort === undefined && reach.kind === 'privateNetwork') return invalid();
  if (hostPort !== undefined) DeploymentServiceExportV1Schema.shape.containerPort.parse(hostPort);
  const document = parseDocument(definition.document, { merge: true });
  if (document.errors.length || !listPrivateServiceExportServices(content).includes(selection.service)) return invalid();
  const service = document.getIn(['services', selection.service], true);
  if (!isMap(service)) return invalid();
  const ports = service.get('ports', true);
  if (ports !== undefined && !isSeq(ports)) return invalid();
  const currentPorts: unknown[] = ports ? ports.toJSON() : [];
  const retained = currentPorts.filter(value => {
    const port = readPublication(value);
    return port.protocol !== 'tcp' || port.target !== selection.containerPort;
  });
  // The Happier network reaches a loopback publication on this Machine; a joined network binds its own address.
  service.set('ports', [...retained, {
    target: selection.containerPort,
    ...(hostPort === undefined ? {} : { published: String(hostPort) }),
    host_ip: reach.kind === 'happierNetwork' ? '127.0.0.1' : reach.hostAddress,
    protocol: 'tcp',
  }]);
  const { serviceExports, authoredExport } = appendPrivateServiceExport(content, selection);
  const patch = privateServiceExportPatch(definition, storedComposeDocumentText(document), serviceExports);
  return { patch, authoredExport };
}

/** Author the two existing Environment update content operands together. */
export function buildPrivateServiceExportPatch(content: DeploymentEnvironmentContentV1, selection: PrivateServiceExportSelection) {
  return buildStoredPrivateServiceExportAuthoring(content, selection).patch;
}

function nextPrivateServiceExportKey(content: DeploymentEnvironmentContentV1, preferredKey: string): string {
  const keys = new Set(content.ownServer?.serviceExports?.map(entry => entry.key));
  let key = preferredKey;
  for (let suffix = 2; keys.has(key); suffix += 1) key = `${preferredKey}-${suffix}`;
  return key;
}

/**
 * Canonical private-export authoring for both stored-Compose and repository-defined Environments:
 * - stored: updates stored Compose YAML + ownServer.serviceExports together.
 * - repository: updates ownServer.serviceExports only (never a hidden stored override) and returns the
 *   reviewed repository Compose port update specification for the Connect Workflow's merge gate.
 */
export function buildPrivateServiceExportAuthoring(
  content: DeploymentEnvironmentContentV1,
  request: Omit<PrivateServiceExportSelection, 'key'> & { key?: string },
): PrivateServiceExportAuthoringResult {
  const selection = { ...request, key: request.key ?? nextPrivateServiceExportKey(content, request.service) };
  if (content.definition.kind === 'stored') {
    return buildStoredPrivateServiceExportAuthoring(content, selection);
  }
  if (content.definition.kind !== 'repository') {
    throw Object.assign(new Error('needs_repository'), { code: 'needs_repository' });
  }
  const { hostPort, reach } = selection;
  if (hostPort === undefined && reach.kind === 'privateNetwork') return invalid();
  if (hostPort !== undefined) DeploymentServiceExportV1Schema.shape.containerPort.parse(hostPort);
  const { serviceExports, authoredExport } = appendPrivateServiceExport(content, selection);
  const patch = DeploymentEnvironmentContentPatchV1Schema.parse({ ownServer: { serviceExports } });
  return {
    patch,
    authoredExport,
    repositoryUpdate: {
      ref: content.definition.ref,
      composePath: content.definition.compose?.path ?? 'compose.yaml',
      service: selection.service,
      containerPort: selection.containerPort,
      hostAddress: reach.kind === 'happierNetwork' ? '127.0.0.1' : reach.hostAddress,
      ...(hostPort === undefined ? {} : { hostPort }),
    },
  };
}

/** Stop the saved export with the same Environment update that authored it. */
export function buildStopPrivateServiceExportPatch(content: DeploymentEnvironmentContentV1, key: string) {
  const definition = storedDefinition(content);
  const exports = content.ownServer?.serviceExports ?? [];
  const selected = exports.find(entry => entry.key === key);
  if (!selected || !isPrivateServiceExport(selected)) return invalid();
  const retained = exports.filter(entry => entry.key !== key).map(privateExport);
  // Multiple export names can use one publication. Remove only the name when another still uses it.
  if (retained.some(entry => entry.service === selected.service && entry.containerPort === selected.containerPort)) {
    return privateServiceExportPatch(definition, definition.document, retained);
  }
  const document = parseDocument(definition.document, { merge: true });
  if (document.errors.length) return invalid();
  const service = document.getIn(['services', selected.service], true);
  if (service === undefined) return privateServiceExportPatch(definition, definition.document, retained);
  if (!isMap(service)) return invalid();
  const ports = service.get('ports', true);
  if (ports === undefined) return privateServiceExportPatch(definition, definition.document, retained);
  if (!isSeq(ports)) return invalid();
  const publications: unknown[] = ports.toJSON();
  const matches = publications.flatMap((value, index) => {
    const { target, protocol, hostAddress } = readPublication(value);
    const isLoopback = hostAddress === '127.0.0.1' || hostAddress === '::1';
    const addressMatches = selected.exposure === 'loopback' ? isLoopback
      : hostAddress !== null && !isLoopback && hostAddress !== '0.0.0.0' && hostAddress !== '::';
    return target === selected.containerPort && protocol === 'tcp' && addressMatches ? [index] : [];
  });
  if (matches.length === 0) return privateServiceExportPatch(definition, definition.document, retained);
  if (matches.length > 1) return invalid();
  ports.items.splice(matches[0]!, 1);
  if (ports.items.length === 0) service.delete('ports');
  return privateServiceExportPatch(definition, storedComposeDocumentText(document), retained);
}

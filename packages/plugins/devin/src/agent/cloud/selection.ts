import { isRecord } from '@happier-dev/plugin-sdk';
import type { RuntimeDescriptorV1 } from '@happier-dev/plugin-sdk/agents/runtime';

export const DEVIN_CLOUD_PLUGIN = 'happier.agent.devin';
export const DEVIN_CLOUD_ACCOUNT = 'devin-cloud-account';
export const DEVIN_REST_PURPOSE = 'devin-rest';
export const DEVIN_CLOUD_CREDENTIAL_PURPOSE = {
    consumer: { pluginId: DEVIN_CLOUD_PLUGIN, localId: 'devin' },
    purpose: DEVIN_REST_PURPOSE,
} as const;

export const DEVIN_CLOUD_ORGANIZATION_ID_PATTERN = /^[^/\s]+$(?![\s\S])/u;
export const DEVIN_CLOUD_REPOSITORY_PATTERN = /^[^/\s]+\/[^/\s]+$/u;

export type DevinCloudEnvironment = Readonly<{ organizationId: string; repo: string }>;

function readEnvironment(value: unknown): DevinCloudEnvironment | null {
    if (!isRecord(value) || typeof value.organizationId !== 'string' || typeof value.repo !== 'string') return null;
    return { organizationId: value.organizationId, repo: value.repo };
}

export function readDevinCloudEnvironment(value: unknown): DevinCloudEnvironment | null {
    if (!isRecord(value) || Object.keys(value).length !== 1 || typeof value.savedEnvironmentId !== 'string') return null;
    const savedId = value.savedEnvironmentId;
    const separator = savedId.indexOf('/');
    if (separator <= 0) return null;
    const environment = { organizationId: savedId.slice(0, separator), repo: savedId.slice(separator + 1) };
    return isDevinCloudEnvironmentValid(environment) ? environment : null;
}

export function formatDevinCloudEnvironment(environment: DevinCloudEnvironment): string {
    return isDevinCloudEnvironmentValid(environment) ? `${environment.organizationId}/${environment.repo}` : '';
}

export function isDevinCloudEnvironmentValid(environment: DevinCloudEnvironment): boolean {
    return DEVIN_CLOUD_ORGANIZATION_ID_PATTERN.test(environment.organizationId) && DEVIN_CLOUD_REPOSITORY_PATTERN.test(environment.repo);
}

export function readDevinCloudDescriptor(descriptor: RuntimeDescriptorV1 | undefined): DevinCloudEnvironment | null {
    if (descriptor?.agentId !== 'devin' || descriptor.agent.source !== 'cloud') return null;
    const environment = readEnvironment(descriptor.agent);
    return environment && isDevinCloudEnvironmentValid(environment) ? environment : null;
}

export function buildDevinCloudDescriptor(environment: DevinCloudEnvironment): RuntimeDescriptorV1 {
    return { v: 1, agentId: 'devin', agent: { source: 'cloud', ...environment } };
}

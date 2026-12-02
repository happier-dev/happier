import { resolveDeploymentTelemetryCapabilitiesV1, type DeploymentTelemetryCapabilitiesV1 } from '@happier-dev/protocol/deployments/deploymentTelemetryV1';

import type { TelemetryTab } from './DeploymentTelemetryPanel';

export const DEPLOYMENT_INSIGHTS_LENSES = ['product', 'errors', 'traces', 'metrics'] as const;
type Lens = typeof DEPLOYMENT_INSIGHTS_LENSES[number] | 'enable';

export type DeploymentInsightsLocation =
    | Readonly<{ kind: 'index' | 'enable' }>
    | Readonly<{ kind: 'environment'; projectSourceId: string; environmentId: string; lens: Lens }>;

export function deploymentInsightsPath(environment: Readonly<{ id: string; projectSourceId: string }>, lens: Lens): string {
    return `environment/${environment.projectSourceId}/${environment.id}/${lens}`;
}

export function readDeploymentInsightsPath(subPath: string): DeploymentInsightsLocation {
    if (subPath === 'enable') return { kind: 'enable' };
    const [root, projectSourceId, environmentId, lens, trailing] = subPath.split('/');
    if (root !== 'environment' || !projectSourceId || !environmentId || trailing !== undefined) return { kind: 'index' };
    const knownLens = lens === 'enable' ? lens : DEPLOYMENT_INSIGHTS_LENSES.find(candidate => candidate === lens);
    return knownLens ? { kind: 'environment', projectSourceId, environmentId, lens: knownLens } : { kind: 'index' };
}

export function telemetryTabForInsights(lens: Lens, configured?: DeploymentTelemetryCapabilitiesV1): TelemetryTab {
    switch (lens) {
        case 'enable':
        case 'product': return 'product';
        // The native Endpoints view owns the Exceptions summary and its triage hand-off.
        case 'errors': return 'endpoints';
        case 'traces': return 'traces';
        case 'metrics': {
            const capabilities = resolveDeploymentTelemetryCapabilitiesV1(configured);
            return capabilities.metrics ? 'metrics' : 'llmCalls';
        }
    }
}

import { describe, expect, it } from 'vitest';

import { deploymentInsightsPath, readDeploymentInsightsPath, telemetryTabForInsights } from './deploymentInsightsNavigation';

describe('Insights navigation', () => {
    const environment = { id: 'preview-1', projectSourceId: 'my-project' };

    it('reopens the same Environment and lens from the page location', () => {
        for (const lens of ['product', 'errors', 'traces', 'metrics', 'enable'] as const) {
            expect(readDeploymentInsightsPath(deploymentInsightsPath(environment, lens))).toEqual({
                kind: 'environment', projectSourceId: 'my-project', environmentId: 'preview-1', lens,
            });
        }
        expect(readDeploymentInsightsPath('enable')).toEqual({ kind: 'enable' });
        expect(readDeploymentInsightsPath('environment/my-project/preview-1/unknown')).toEqual({ kind: 'index' });
        expect(readDeploymentInsightsPath('environment/my-project/preview-1/product/extra')).toEqual({ kind: 'index' });
    });

    it('takes each lens to the existing native Telemetry surface and reaches LLM-only Environments', () => {
        expect(telemetryTabForInsights('product')).toBe('product');
        expect(telemetryTabForInsights('errors')).toBe('endpoints');
        expect(telemetryTabForInsights('traces')).toBe('traces');
        expect(telemetryTabForInsights('metrics', { metrics: true, appLlmCost: true })).toBe('metrics');
        expect(telemetryTabForInsights('metrics', { appLlmCost: true })).toBe('llmCalls');
    });
});

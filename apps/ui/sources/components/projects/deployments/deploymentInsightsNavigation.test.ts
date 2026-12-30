import { describe, expect, it } from 'vitest';

import { deploymentFlagEnvironmentId, deploymentInsightsPath, readDeploymentInsightsPath, telemetryTabForInsights } from './deploymentInsightsNavigation';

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

    it('opens a flag from the project-wide list in an Environment that has it', () => {
        const staging = { environmentId: 'staging', production: false }, production = { environmentId: 'production', production: true };
        expect(deploymentFlagEnvironmentId('staging', [production, staging])).toBe('staging');
        expect(deploymentFlagEnvironmentId('preview', [production, staging])).toBe('production');
        expect(deploymentFlagEnvironmentId('preview', [staging])).toBe('staging');
        expect(deploymentFlagEnvironmentId('preview', [])).toBe('preview');
    });

    it('takes each lens to the existing native Telemetry surface and preserves the combined Metrics and LLM destination', () => {
        expect(telemetryTabForInsights('product')).toBe('product');
        expect(telemetryTabForInsights('errors')).toBe('endpoints');
        expect(telemetryTabForInsights('traces')).toBe('traces');
        expect(telemetryTabForInsights('metrics')).toBe('metricsOrLlm');
    });

    it('reopens version and event lenses with their exact key and recognizes the creation pages', () => {
        for (const lens of ['tests', 'flags', 'events'] as const) {
            const key = 'offers/été';
            const location = { kind: 'environment', projectSourceId: 'my-project', environmentId: 'preview-1', lens };
            const path = deploymentInsightsPath(environment, lens, key);
            expect(path).toBe(`environment/my-project/preview-1/${lens}/offers%2F%C3%A9t%C3%A9`);
            expect(readDeploymentInsightsPath(path)).toEqual({ ...location, key });
            expect(readDeploymentInsightsPath(deploymentInsightsPath(environment, lens))).toEqual(location);
            expect(telemetryTabForInsights(lens)).toBeUndefined();
        }
        expect(readDeploymentInsightsPath('environment/project-1/environment-1/newTest')).toEqual({ kind: 'environment', projectSourceId: 'project-1', environmentId: 'environment-1', lens: 'newTest' });
        expect(readDeploymentInsightsPath('environment/project-1/environment-1/newFlag')).toEqual({ kind: 'environment', projectSourceId: 'project-1', environmentId: 'environment-1', lens: 'newFlag' });
        expect(readDeploymentInsightsPath('environment/my-project/preview-1/flags/%ZZ')).toEqual({ kind: 'index' });
    });
});

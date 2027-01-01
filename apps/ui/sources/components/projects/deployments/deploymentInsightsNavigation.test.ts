import { describe, expect, it } from 'vitest';

import { readProductFilterRouteParam, removeProductFilter } from './productAnalytics/productAnalyticsModel';
import { buildDeploymentTestProductHref, deploymentFlagEnvironmentId, deploymentInsightsPath, isDeploymentVersionInsightsLocation, readDeploymentInsightsPath, telemetryTabForInsights } from './deploymentInsightsNavigation';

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
        expect(readDeploymentInsightsPath('environment/my-project/preview-1/product/extra/trailing')).toEqual({ kind: 'index' });
    });

    it('reopens Product with the exact funnel id', () => {
        const path = deploymentInsightsPath(environment, 'product', 'checkout/paid');
        expect(readDeploymentInsightsPath('environment/my-project/preview-1/product/checkout%2Fpaid'))
            .toEqual({ kind: 'environment', projectSourceId: 'my-project', environmentId: 'preview-1', lens: 'product', key: 'checkout/paid' });
        expect(path).toBe('environment/my-project/preview-1/product/checkout%2Fpaid');
    });

    it('reopens Product with the exact test, version and browser values and removes a dependent version with its test', () => {
        const href = buildDeploymentTestProductHref({
            serverId: 'home', projectSourceId: environment.projectSourceId, environmentId: environment.id,
        }, 'question/&', 'changed/2', { dimension: 'browser', operator: 'is', value: 'Mobile Safari' });
        const params = new URL(href, 'https://example.test').searchParams;
        expect(readDeploymentInsightsPath(params.get('deploymentInsights')!)).toMatchObject({ lens: 'product', environmentId: environment.id });
        const filters = readProductFilterRouteParam(params.get('productFilters') ?? undefined);
        expect(filters).toEqual([
            { dimension: 'test', operator: 'is', value: 'question/&' },
            { dimension: 'version', operator: 'is', value: 'changed/2' },
            { dimension: 'browser', operator: 'is', value: 'Mobile Safari' },
        ]);
        expect(removeProductFilter(filters, 'test')).toEqual([{ dimension: 'browser', operator: 'is', value: 'Mobile Safari' }]);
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
        for (const lens of ['newTest', 'newFlag'] as const) expect(isDeploymentVersionInsightsLocation(readDeploymentInsightsPath(deploymentInsightsPath(environment, lens)))).toBe(true);
        const event = 'Order paid/€';
        expect(readDeploymentInsightsPath(deploymentInsightsPath(environment, 'newTest', event))).toMatchObject({ lens: 'newTest', key: event });
        expect(readDeploymentInsightsPath(deploymentInsightsPath(environment, 'tests', 'payment', { fromEvent: event })))
            .toMatchObject({ lens: 'tests', key: 'payment', fromEvent: event });
        expect(readDeploymentInsightsPath(deploymentInsightsPath(environment, 'tests', 'payment', 2))).toMatchObject({ lens: 'tests', key: 'payment', round: 2 });
        expect(readDeploymentInsightsPath('environment/my-project/preview-1/flags/%ZZ')).toEqual({ kind: 'index' });
    });
});

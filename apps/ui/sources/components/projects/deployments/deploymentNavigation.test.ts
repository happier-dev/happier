import { describe, expect, it } from 'vitest';

import { buildDeploymentEnvironmentHref } from './deploymentNavigation';

describe('deployment environment navigation', () => {
    it('keeps receipt links compatible with the App deployment route parser', () => {
        const href = buildDeploymentEnvironmentHref({
            serverId: 'home/1',
            projectSourceId: 'source/1',
            environmentId: 'environment/1',
            deploymentId: 'deployment/1',
        });
        const url = new URL(href, 'https://app.test');

        expect(url.pathname).toBe('/deployments/source%2F1');
        expect(url.searchParams.get('serverId')).toBe('home/1');
        expect(url.searchParams.get('deploymentEnvironment')).toBe('environment/1');
        expect(url.searchParams.get('deployment')).toBe('deployment/1');
    });
});

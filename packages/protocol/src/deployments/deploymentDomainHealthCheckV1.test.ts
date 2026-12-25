import { describe, expect, it } from 'vitest';
import { readDeploymentDomainAddressV1, readDeploymentDomainServingUrlV1 } from './deploymentDomainContentV1.js';
import { DeploymentDomainHealthCheckV1Schema, withDeploymentDomainHealthCheckDefaultV1 } from './deploymentDomainHealthCheckV1.js';

describe('Domain outside check default', () => {
    it('gives a native Domain without a check the root path and no exact status, and keeps an authored check', () => {
        const native = { hostname: 'app.test', target: { service: 'web', containerPort: 80 } };
        expect(withDeploymentDomainHealthCheckDefaultV1(native)).toEqual({ ...native, healthCheck: { path: '/' } });
        const authored = { ...native, healthCheck: { path: '/health', expectStatus: 204 } };
        expect(withDeploymentDomainHealthCheckDefaultV1(authored)).toBe(authored);
        const provider = { hostname: 'app.test', target: { kind: 'provider' as const } };
        expect(withDeploymentDomainHealthCheckDefaultV1(provider)).toBe(provider);
        expect(DeploymentDomainHealthCheckV1Schema.safeParse({ path: '/' }).success).toBe(true);
    });
});

describe('Domain address', () => {
    const target = { service: 'web', containerPort: 80 };
    const temporary = { target, ingress: { provider: { kind: 'builtin' as const, id: 'tailscaleServe' as const },
        config: { machineId: 'machine' }, credentialRefs: [] } };
    it('keeps the HTTPS port a temporary provider assigned, and accepts no port on any other name', () => {
        const assigned = { ...temporary, hostname: 'home.tailnet.ts.net:24430' };
        expect(readDeploymentDomainAddressV1(assigned)).toBe('home.tailnet.ts.net:24430');
        expect(readDeploymentDomainServingUrlV1(assigned)).toBe('https://home.tailnet.ts.net:24430/');
        expect(readDeploymentDomainAddressV1({ ...temporary, hostname: 'home.tailnet.ts.net' })).toBe('home.tailnet.ts.net');
        for (const hostname of ['home.tailnet.ts.net:0', 'home.tailnet.ts.net:70000', 'home.tailnet.ts.net:24430/path', 'user@home.tailnet.ts.net:24430'])
            expect(readDeploymentDomainAddressV1({ ...temporary, hostname })).toBeNull();
        expect(readDeploymentDomainAddressV1({ target, hostname: 'app.example.com:8443' })).toBeNull();
        expect(readDeploymentDomainServingUrlV1({ target, hostname: 'app.example.com:8443' })).toBeNull();
    });
});

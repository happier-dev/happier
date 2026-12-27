import { describe, expect, it, vi } from 'vitest';
import { nativeCaddyDomainRouteIdsV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentDomainContentV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { withDeploymentDomainHealthCheckDefaultV1 } from '@happier-dev/protocol/deployments/deploymentDomainHealthCheckV1';
import { materializeCaddyDomainRouteV1, materializeCaddyInitialConfigV1,
    materializeCaddyDomainRemovalV1, materializeCaddyDomainReplicaSetV1 } from './caddyRouteMaterialization';
import { logger } from '@/ui/logger';

describe('Caddy public TLS materialization', () => {
    it('keeps the root outside a path-scoped redirect with a default Domain check', () => {
        const content = DeploymentDomainContentV1Schema.parse({ hostname: 'www.example.test',
            target: { service: 'web', containerPort: 3000, path: '/shop', redirectTo: 'https://store.example.test' } });
        if (content.hostname === null || content.target.kind === 'provider') throw new Error('Expected a native Domain');
        const domain = withDeploymentDomainHealthCheckDefaultV1({ ...content, hostname: content.hostname, target: content.target });
        const { route } = materializeCaddyDomainRouteV1({ domainId: 'shop', listener: 'public', domain,
            upstreams: { kind: 'replicas', containerNames: ['web-1'] }, privateSourceRanges: [] });
        expect(route).toHaveProperty('handle.0.routes.0.handle.0', expect.objectContaining({ status_code: 308,
            headers: { Location: ['https://store.example.test{http.request.uri}'] } }));
        expect(route.match).toEqual([
            { host: ['www.example.test'], path: ['/shop*'] },
            { host: ['www.example.test'], path_regexp: { pattern: '^/shop$' } },
        ]);
    });

    it.each(['public', 'privateOrigin'] as const)('serves maintenance on %s and restores the normal route when disabled', listener => {
        const input: Parameters<typeof materializeCaddyDomainRouteV1>[0] = { domainId: 'app', listener,
            domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 3000, path: '/app' } },
            upstreams: { kind: 'replicas', containerNames: ['web-1'] }, privateSourceRanges: [] };
        const enabled = { ...input, domain: { ...input.domain, maintenancePage: true as const } };
        const material = materializeCaddyDomainRouteV1(enabled);
        expect(material.route.match).toEqual([{ host: ['app.example.test'], path: ['/app*'] }]);
        expect(material.route).toHaveProperty('handle.0.routes.0', { terminal: true, handle: [{
            handler: 'static_response', status_code: 503, headers: { 'Content-Type': ['text/plain; charset=utf-8'] },
            body: expect.stringMatching(/back soon/i),
        }] });
        const observed = materializeCaddyDomainRemovalV1(enabled, { route: material.route });
        expect(observed?.observedReplicaNames).toEqual(['web-1']);
        if (!observed) throw new Error('Expected the Domain to remain observable during maintenance');
        expect(materializeCaddyDomainReplicaSetV1(observed, ['web-2']).route).toEqual(
            materializeCaddyDomainRouteV1({ ...enabled, upstreams: { kind: 'replicas', containerNames: ['web-2'] } }).route);
        expect(materializeCaddyDomainRouteV1(input).route).toHaveProperty('handle.0.routes.0.handle.1.handler', 'reverse_proxy');
    });

    it('preserves Domain authentication before the maintenance response', () => {
        const input: Parameters<typeof materializeCaddyDomainRouteV1>[0] = {
            domainId: 'private', listener: 'public', privateSourceRanges: [],
            domain: { hostname: 'private.example.test', target: { service: 'web', containerPort: 3000 }, maintenancePage: true },
            basicAuth: [{ username: 'operator', bcryptHash: 'existing-hash' }],
            upstreams: { kind: 'replicas', containerNames: ['web-1'] },
        };
        const material = materializeCaddyDomainRouteV1(input);
        expect(material.route).toHaveProperty('handle.0.routes.0.handle.0.handler', 'authentication');
        expect(material.route).toHaveProperty('handle.0.routes.1.handle.0.status_code', 503);
        expect(materializeCaddyDomainRemovalV1(input, { route: material.route })?.observedReplicaNames).toEqual(['web-1']);
    });

    it('routes a deployed telemetry App through its private declared replica port as a local origin', () => {
        const material = materializeCaddyDomainRouteV1({ domainId: 'collector-app', listener: 'privateOrigin',
            domain: { hostname: 'collector.example.test', target: { kind: 'telemetry' } },
            upstreams: { kind: 'replicas', containerNames: ['collector-1'], containerPort: 4318 },
            telemetryPrivateHosts: ['100.70.0.2'], privateSourceRanges: ['100.64.0.0/10'] });
        expect(material.replicaProxy?.upstreams).toEqual([{ dial: 'collector-1:4318' }]);
        expect(material.replicaProxy).toHaveProperty('headers.request.delete', ['X-Happier-Fallback']);
        expect(material.route.match).toEqual([{ host: ['collector.example.test', '100.70.0.2'] }]);
        const observed = materializeCaddyDomainRemovalV1({ domainId: 'collector-app', listener: 'privateOrigin',
            domain: { hostname: 'collector.example.test', target: { kind: 'telemetry' } } },
            { route: material.route, fallbackRoute: material.fallbackRoute });
        expect(observed?.replicaProxy?.upstreams).toEqual([{ dial: 'collector-1:4318' }]);
        if (!observed) throw new Error('The installed collector App route must remain observable');
        expect(materializeCaddyDomainReplicaSetV1(observed, ['collector-2']).replicaProxy?.upstreams)
            .toEqual([{ dial: 'collector-2:4318' }]);
    });
    it('routes an unprobed Domain without active checks, extra path matches or authentication exemptions', () => {
        const material = materializeCaddyDomainRouteV1({ domainId: 'unchecked', listener: 'privateOrigin',
            domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 3000, path: '/app' } },
            upstreams: { kind: 'replicas', containerNames: ['web-1'] }, privateSourceRanges: ['100.64.0.0/10'],
            basicAuth: [{ username: 'reader', bcryptHash: 'boundary-hash' }] });
        expect(material.route.match).toEqual([{ host: ['app.example.test'], path: ['/app*'] }]);
        expect(material.route).toHaveProperty('handle.0.routes.0.handle.0.handler', 'authentication');
        expect(material.route).not.toHaveProperty('handle.0.routes.0.match');
        expect(material.replicaProxy?.upstreams).toEqual([{ dial: 'web-1:3000' }]);
        expect(material.replicaProxy).not.toHaveProperty('health_checks');
    });
    it('adds Caddy active checks and their auth exemption only for an explicitly expected status', () => {
        const input: Parameters<typeof materializeCaddyDomainRouteV1>[0] = { domainId: 'default-check', listener: 'privateOrigin',
            domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 }, healthCheck: { path: '/' } },
            upstreams: { kind: 'replicas', containerNames: ['web-1'] }, privateSourceRanges: ['100.64.0.0/10'],
            basicAuth: [{ username: 'reader', bcryptHash: 'boundary-hash' }] };
        const defaulted = materializeCaddyDomainRouteV1(input);
        expect(defaulted.replicaProxy).not.toHaveProperty('health_checks');
        expect(defaulted.route).not.toHaveProperty('handle.0.routes.0.match');
        const explicit = materializeCaddyDomainRouteV1({ ...input, domain: { ...input.domain, healthCheck: { path: '/', expectStatus: 200 } } });
        expect(explicit.replicaProxy).toHaveProperty('health_checks.active', expect.objectContaining({ uri: '/', expect_status: 200 }));
    });
    it('exempts only the exact uncleaned private GET health path and keeps public health authenticated', () => {
        for (const path of ['/healthz', '/', '/health"check']) {
            const input: Parameters<typeof materializeCaddyDomainRouteV1>[0] = { domainId: 'health-auth', listener: 'privateOrigin',
                domain: { hostname: 'app.example.test', target: { service: 'web', containerPort: 3000 },
                    healthCheck: { path, expectStatus: 200 } },
                upstreams: { kind: 'replicas', containerNames: ['web-1'] }, privateSourceRanges: ['100.64.0.0/10'],
                basicAuth: [{ username: 'reader', bcryptHash: 'boundary-hash' }] };
            const privateRoute = materializeCaddyDomainRouteV1(input).route;
            expect(privateRoute).toHaveProperty('handle.0.routes.0.match.0.not.0', {
                method: ['GET'], expression: `{http.request.uri.path} == ${JSON.stringify(path)}`,
                remote_ip: { ranges: input.privateSourceRanges },
            });
            expect(materializeCaddyDomainRouteV1({ ...input, listener: 'public' }).route)
                .not.toHaveProperty('handle.0.routes.0.match');
        }
    });

    it('keeps the private origin plain while seeding public TLS and HTTP redirect owners only when requested', () => {
        const privateOnly = materializeCaddyInitialConfigV1({ adminSocket: '/run/caddy/admin.sock', originListen: [':8080'] });
        expect(Object.keys(privateOnly.apps.http.servers)).toEqual(['happier_private']);
        expect(privateOnly.apps.http.servers.happier_private?.automatic_https).toEqual({ disable: true });
        expect(privateOnly.apps).not.toHaveProperty('tls');
        const publicInput = { adminSocket: '/run/caddy/admin.sock', originListen: [':8080'] as const,
            publicListen: [':443'] as const, publicHttpListen: [':80'] as const };
        const publicConfig = materializeCaddyInitialConfigV1(publicInput);
        expect(publicConfig.apps.http.servers.happier_public).toMatchObject({ listen: [':443'], tls_connection_policies: [{}] });
        expect(publicConfig.apps.http.servers.happier_public_http).toMatchObject({ listen: [':80'], automatic_https: { disable: true } });
        expect(publicConfig.apps).toHaveProperty('tls.certificates.load_pem', []);
    });

    it('renders custom SNI selection, exact owned certificate tags and canonical redirects without weakening auth', () => {
        const input = { domainId: 'domain-public', listener: 'public' as const,
            domain: { hostname: 'www.example.test', target: { service: 'web', containerPort: 3000, redirectTo: 'https://example.test' },
                healthCheck: { path: '/healthz', expectStatus: 200 } },
            upstreams: { kind: 'replicas' as const, containerNames: ['app-web-1'] as const }, privateSourceRanges: [],
            publicTls: { kind: 'custom' as const, certificatePem: 'certificate-role-content', privateKeyPem: 'private-key-role-content' },
            basicAuth: [{ username: 'reader', bcryptHash: 'bcrypt-boundary-value' }] };
        const material = materializeCaddyDomainRouteV1(input);
        const ids = nativeCaddyDomainRouteIdsV1(input.domainId, input.listener);
        expect(material).toHaveProperty('tls.certificate', { '@id': ids.certificateId,
            certificate: 'certificate-role-content', key: 'private-key-role-content', tags: [ids.certificateId] });
        expect(material).toHaveProperty('tls.connectionPolicy', { '@id': ids.tlsPolicyId,
            match: { sni: ['www.example.test'] }, certificate_selection: { any_tag: [ids.certificateId] } });
        expect(material).toHaveProperty('tls.redirectRoute.handle.0.headers.Location', ['https://www.example.test{http.request.uri}']);
        expect(material.route).toHaveProperty('handle.0.routes.0.handle.0.handler', 'authentication');
        expect(material.route).toHaveProperty('handle.0.routes.1.handle.0.headers.Location', ['https://example.test{http.request.uri}']);
        const privateMaterial = materializeCaddyDomainRouteV1({ ...input, listener: 'privateOrigin' });
        expect(privateMaterial).not.toHaveProperty('tls');
        expect(privateMaterial.route).toHaveProperty('handle.0.routes.1.handle.1.handler', 'reverse_proxy');
    });

    it('normalizes a declared canonical Domain or URL prefix and refuses unsupported destination grammar', () => {
        const input = { domainId: 'canonical', listener: 'public' as const, privateSourceRanges: [],
            upstreams: { kind: 'replicas' as const, containerNames: ['web-1'] as const },
            domain: { hostname: 'www.example.test', target: { service: 'web', containerPort: 3000, redirectTo: 'example.test' },
                healthCheck: { path: '/healthz', expectStatus: 200 } } };
        const location = (redirectTo: string) => materializeCaddyDomainRouteV1({ ...input, domain: { ...input.domain,
            target: { ...input.domain.target, redirectTo } } }).route;
        expect(location('example.test')).toHaveProperty('handle.0.routes.0.handle.0.headers.Location', ['https://example.test{http.request.uri}']);
        expect(location('http://example.test/prefix/')).toHaveProperty('handle.0.routes.0.handle.0.headers.Location', ['http://example.test/prefix{http.request.uri}']);
        for (const destination of ['javascript:alert(1)', 'https://user:password@example.test', 'https://example.test/?q=1', 'https://example.test/#fragment']) {
            expect(() => location(destination)).toThrowError(expect.objectContaining({ code: 'invalid_parameters' }));
        }
        const logged = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
        try {
            expect(() => location('https://[PRIVATE-invalid-host'))
                .toThrowError(expect.objectContaining({ code: 'invalid_parameters' }));
            expect(logged).toHaveBeenCalledWith('[Deployment] Domain redirect parse failed', expect.objectContaining({
                phase: 'deployment.domain.redirect_parse', errorClass: 'TypeError', errorCode: 'ERR_INVALID_URL',
            }));
            expect(JSON.stringify(logged.mock.calls)).not.toContain('PRIVATE');
        } finally { logged.mockRestore(); }
    });

    it.each(['app.example.com', 'replay135-cli-dj18.localhost', 'localhost', '127.0.0.1'])('leaves managed issuer selection for %s to Caddy', hostname => {
        const input = { domainId: 'domain-managed', listener: 'public' as const,
            domain: { hostname, target: { service: 'web', containerPort: 3000 }, healthCheck: { path: '/', expectStatus: 200 } },
            upstreams: { kind: 'replicas' as const, containerNames: ['app-web-1'] as const }, privateSourceRanges: [] };
        expect(materializeCaddyDomainRouteV1(input)).not.toHaveProperty('tls.automationPolicy');
        expect(materializeCaddyDomainRouteV1({ ...input, listener: 'privateOrigin' })).not.toHaveProperty('tls');
    });
});

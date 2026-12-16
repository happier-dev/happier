import { describe, expect, it } from 'vitest';
import { admitStoredComposeDefinition, normalizeStoredComposeDefinitionInput, parseNativeComposeSource,
    readStoredComposeMoveStorageFailure, reviewComposeCopyStorage, storedComposeDefinitionDigest } from './nativeComposeSource';

describe('stored Compose source syntax', () => {
    it('saves a captured bind and keeps a legacy outside bind movable to a repository', async () => {
        const document = (source: string) => JSON.stringify({ services: { app: { image: 'app:1',
            volumes: [{ type: 'bind', source, target: '/app.conf' }] } } });
        const publicFiles = [{ path: 'cfg/app.conf', content: 'setting=value\n' }];
        const captured = { from: 'compose' as const, document: document('./cfg/app.conf'), profiles: [], services: ['app'], publicFiles };
        await expect(normalizeStoredComposeDefinitionInput(captured)).resolves.toMatchObject({ publicFiles });

        const outside = { ...captured, document: document('/outside/app.conf') };
        await expect(normalizeStoredComposeDefinitionInput(outside)).rejects.toMatchObject({ code: 'needs_repository' });
        const legacy = { kind: 'stored' as const, contentRevision: 1, document: outside.document, profiles: outside.profiles,
            services: outside.services, publicFiles, composeDigest: storedComposeDefinitionDigest(outside) };
        await expect(admitStoredComposeDefinition(legacy, 'repository')).resolves.toEqual(legacy);
    });

    it('preserves YAML merge semantics at the native source entry point', async () => {
        const source = await parseNativeComposeSource('x-base: &base\n  image: app:1\nservices:\n  app:\n    <<: *base\n    environment: ["MODE=production"]\n');
        expect(source.services).toEqual({ app: { image: 'app:1', environment: ['MODE=production'] } });
    });

    it.each(['[', '[]', 'null', '42'])('retains invalid_request for invalid or non-object source %s', async document => {
        await expect(parseNativeComposeSource(document)).rejects.toMatchObject({ code: 'invalid_request' });
    });
});

describe('stored Compose Move host storage', () => {
    it.each([
        { name: 'absolute short bind', mount: '/srv/pg:/var/lib/postgresql/data', reason: 'writable_host_bind' },
        { name: 'Windows short bind', mount: 'C:\\pg:D:\\store:rw', reason: 'writable_host_bind' },
        { name: 'long bind without read_only', mount: { type: 'bind', source: '/srv/pg', target: '/data' }, reason: 'writable_host_bind' },
        { name: 'dynamic short mount', mount: '${DATA_MOUNT}', reason: 'unresolved_mount' },
    ])('refuses potentially writable host data in $name', async ({ mount, reason }) => {
        const document = JSON.stringify({ services: { app: { volumes: [mount] } } });
        await expect(readStoredComposeMoveStorageFailure(document, ['app']))
            .resolves.toMatchObject({ errorCode: 'deployment_move_has_local_data', details: { reason } });
    });

    it('allows explicit read-only binds and system mounts on the deployed services', async () => {
        const document = JSON.stringify({ services: {
            app: { volumes_from: ['container:base:ro'], volumes: ['/srv/config:/config:ro,Z', 'C:\\config:D:\\config:ro', '/dev/null:/null',
                { type: 'bind', source: '/srv/config', target: '/config2', read_only: true },
                { type: 'tmpfs', target: '/tmp' }] },
            skipped: { volumes: ['/srv/data:/data'] },
        } });
        await expect(readStoredComposeMoveStorageFailure(document, ['app'])).resolves.toBeNull();
    });

    it('refuses mounts inherited from a container without proof they are read-only', async () => {
        const document = JSON.stringify({ services: { app: { volumes_from: ['container:ro'] } } });
        await expect(readStoredComposeMoveStorageFailure(document, ['app']))
            .resolves.toMatchObject({ errorCode: 'deployment_move_has_local_data' });
    });

    it('identifies the service and literal container target without exposing the host path', async () => {
        const document = JSON.stringify({ services: { web: { volumes: ['/dev/null:/null',
            '/private/customer-secret:/data',
        ] } } });
        const result = await readStoredComposeMoveStorageFailure(document, ['web']);
        expect(result).toEqual({ errorCode: 'deployment_move_has_local_data',
            details: { service: 'web', mount: '/data', reason: 'writable_host_bind' },
        });
    });

    it('uses the declaration locator for a known host bind with a substituted container target', async () => {
        const document = JSON.stringify({ services: { web: { volumes: ['/dev/null:/null',
            { type: 'bind', source: '/private/customer-secret', target: '${SECRET_TARGET}' },
        ] } } });
        const result = await readStoredComposeMoveStorageFailure(document, ['web']);
        expect(result).toEqual({ errorCode: 'deployment_move_has_local_data',
            details: { service: 'web', mount: 'volumes[1]', reason: 'writable_host_bind' },
        });
    });

    it.each(['/var/lib/postgresql/data', { type: 'volume', target: '/var/lib/postgresql/data' }])(
        'refuses a declared anonymous volume %j', async mount => {
            const document = JSON.stringify({ services: { db: { volumes: [mount] } } });
            await expect(readStoredComposeMoveStorageFailure(document, ['db'])).resolves.toMatchObject({
                errorCode: 'deployment_move_has_local_data',
                details: { service: 'db', mount: '/var/lib/postgresql/data', reason: 'anonymous_volume' },
            });
        });

    it('leaves stored-relative binds to the serving receipt inventory', async () => {
        const document = JSON.stringify({ services: { web: { volumes: ['./nginx.conf:/etc/nginx/nginx.conf',
            { type: 'bind', source: './config/server.conf', target: '/app/server.conf' },
        ] } } });
        await expect(readStoredComposeMoveStorageFailure(document, ['web'])).resolves.toBeNull();
    });

    it.each(['../outside', './config/../../outside', './config\\..\\..\\outside', '~/.private', '~\\private',
        'C:\\private', 'C:outside', '\\\\host\\share', '${APP_CONFIG}'])(
        'keeps unproven relative or host bind source %s outside receipt custody', async source => {
            const document = JSON.stringify({ services: { web: { volumes: [{ type: 'bind', source, target: '/config' }] } } });
            await expect(readStoredComposeMoveStorageFailure(document, ['web']))
                .resolves.toMatchObject({ errorCode: 'deployment_move_has_local_data' });
        });
});

describe('Compose Duplicate storage review', () => {
    it('adds a storage notice per referenced setting on a host-bound driver_opts volume with interpolation', async () => {
        const document = JSON.stringify({
            services: { db: { image: 'postgres:17', volumes: ['data:/var/lib/postgresql/data'] } },
            volumes: { data: { driver_opts: { type: 'none', o: 'bind', device: '${DATA_DIR}/${SUB_DIR:-/fixture/default}/${DATA_DIR}' } } },
        });
        const review: { sourceEnvironmentId: string; sourceRevision: number; included: string[]; omitted: string[];
            storageNotices?: Array<{ service: string; setting: string }>; } = {
            sourceEnvironmentId: 'source', sourceRevision: 1, included: ['definition:stored'], omitted: [],
        };
        await expect(reviewComposeCopyStorage(document, review)).resolves.toBeUndefined();
        expect(review.storageNotices).toEqual([
            { service: 'data', setting: 'DATA_DIR' },
            { service: 'data', setting: 'SUB_DIR' },
        ]);
        expect(JSON.stringify(review)).not.toContain('/fixture/');
    });
});

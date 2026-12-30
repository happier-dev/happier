import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { DeploymentTemplateRefV1Schema, DeploymentEnvironmentContentV1Schema, type DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { applyEnvironmentSecretBindingsPatchV1 } from '@happier-dev/protocol/deployments/deploymentBindingPatchV1';
import { DeploymentTemplateV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTemplates';
import { type DeploymentTemplateV1 } from '@happier-dev/protocol';
import { createDeploymentSecretVariableBindingV1, createDeploymentVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import {
    prepareDeploymentTemplateInstantiationV1,
    resolveDeploymentTemplateInstantiationBaselineRefV1,
    type DeploymentTemplateInstantiationPreparationInputV1,
    type PreparedDeploymentTemplateInstantiationV1,
} from './prepareDeploymentTemplateInstantiationV1.js';

const source = { services: { db: { image: 'postgres:17', environment: { POSTGRES_PASSWORD: '${DB_PASSWORD}' },
    volumes: ['data:/var/lib/postgresql/data'], healthcheck: { test: ['CMD', 'pg_isready'] } } }, volumes: { data: {} } };
const template = DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'PostgreSQL',
    compose: { document: JSON.stringify(source), profiles: [], services: ['db'], primaryService: 'db' },
    variables: [{ key: 'DB_PASSWORD', label: 'Password', required: true, valueKind: 'string', secret: true,
        sites: [{ service: 'db', path: ['environment', 'POSTGRES_PASSWORD'] }] }], generatedSecrets: [], domains: [],
    volumes: [{ id: 'data', service: 'db', target: '/var/lib/postgresql/data', persistent: true, backup: true, consistency: 'logicalDump' }],
    data: { engine: 'postgres', service: 'db', port: 5432, variables: { password: 'DB_PASSWORD' }, logicalBackup: { adapter: 'postgres-v1' } },
    exports: { database: { service: 'db', port: 5432, defaultExposure: 'internal', env: {
        DATABASE_URL: 'postgres://app:${DB_PASSWORD}@db:5432/app', DIRECT_URL: 'postgres://app:${DB_PASSWORD}@db:5432/app' } } } });
const templateRef = DeploymentTemplateRefV1Schema.parse({ sourceId: 'data', itemId: 'postgres', version: '1',
    ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } });
const binding = createDeploymentSecretVariableBindingV1({ name: 'DB_PASSWORD', phase: 'runtime', resourceId: 'password', resourceRevision: 1 });

it('prepares the collector App without a standalone Domain before selecting it on a monitored Environment', async () => {
    const catalog = JSON.parse(await readFile(new URL('../../../plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8')) as {
        apps: { itemId: string; app: unknown }[];
    };
    const collector = DeploymentTemplateV1Schema.parse(catalog.apps.find(entry => entry.itemId === 'telemetry-collector')?.app);
    const prepared = prepareDeploymentTemplateInstantiationV1({ template: collector,
        templateRef: { ...templateRef, itemId: 'telemetry-collector' }, source: JSON.parse(collector.compose.document),
        bindings: [createDeploymentVariableBindingV1({ name: 'HAPPIER_SERVER_URL', phase: 'runtime',
            source: { kind: 'value', value: 'https://home.example.test' } })] });
    expect(prepared.domains).toEqual([]);
    expect(prepared.services).toEqual(['collector']);
});

function current(environment: Record<string, unknown> = {}) {
    const source = { services: { app: { image: 'app:1', environment, depends_on: ['cache'] }, cache: { image: 'redis:7' } } };
    const content: DeploymentEnvironmentContentV1 = { name: 'Existing', retainPreviousDeployments: 1, bindings: [],
        definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`, document: JSON.stringify(source),
            profiles: [], services: ['app', 'cache'], primaryService: 'app' } };
    return { content, source };
}

describe('stored template preparation', () => {
    it('offers existing Environment services for connection even when selectors include all services', () => {
        const existing = current();
        if (existing.content.definition.kind !== 'stored') throw new Error('Expected stored fixture');
        existing.content.definition.services = [];
        const prepared = prepareDeploymentTemplateInstantiationV1({ template, templateRef, source, bindings: [binding], current: existing });
        expect(prepared.connectToServices).toEqual(['app', 'cache']);
    });

    it.each([
        { fixed: 'external', reverse: false },
        { fixed: 'external', reverse: true },
        { fixed: 'bound', reverse: false },
        { fixed: 'bound', reverse: true },
    ])('adds distinct private and $fixed mounts with reversed definitions: $reverse', ({ fixed, reverse }) => {
        const existing = current();
        const fixedId = fixed === 'external' ? 'data-2' : 'archive';
        const fixedDefinition = fixed === 'external' ? { external: true } : {};
        const definitions = [['data', {}], [fixedId, fixedDefinition]] as const;
        const prepared = prepareDeploymentTemplateInstantiationV1({
            template: { ...template, volumes: [...template.volumes,
                { ...template.volumes[0]!, id: fixedId, target: '/archive' }] },
            templateRef, intent: 'add', bindings: [binding],
            current: { ...existing, source: { ...existing.source, volumes: { data: {} } } },
            source: {
                services: { db: { ...source.services.db, volumes: [...source.services.db.volumes, `${fixedId}:/archive`] } },
                volumes: Object.fromEntries(reverse ? [...definitions].reverse() : definitions),
            },
            ...(fixed === 'bound' ? { volumeBindings: [{ templateVolumeId: fixedId, source: 'data-2' }] } : {}),
        });
        expect(prepared.template.installation?.ordinal).toBe(3);
        expect(JSON.parse(prepared.document)).toMatchObject({
            services: { 'db-3': { volumes: ['data-3:/var/lib/postgresql/data', 'data-2:/archive'] } },
            volumes: { data: {}, 'data-2': fixedDefinition, 'data-3': {} },
        });
        expect(prepared.template.volumes?.map(volume => volume.id)).toEqual(['data-3', 'data-2']);
    });

    it('uses reviewed volume names in Compose mounts and retained backup metadata', () => {
        const prepared = prepareDeploymentTemplateInstantiationV1({ template, templateRef, source,
            bindings: [binding], volumeBindings: [{ templateVolumeId: 'data', source: 'application-data' }] });
        const document = JSON.parse(prepared.document);
        expect(document.services.db.volumes).toEqual(['application-data:/var/lib/postgresql/data']);
        expect(document.volumes).toEqual({ 'application-data': {} });
        expect(prepared.template.volumes).toEqual([expect.objectContaining({ id: 'application-data', target: '/var/lib/postgresql/data' })]);
    });

    it('preserves admitted repository files across template additions and refuses conflicting replacements', () => {
        const existing = current();
        const publicFiles = [{ path: 'files/previous.conf', content: 'retained template configuration' }];
        const repository = { ...existing, publicFiles, content: { ...existing.content,
            definition: { kind: 'repository' as const, ref: 'main', compose: {
                path: 'nested/compose.yaml', profiles: [], services: ['app'],
            } } } };
        const addition = { path: 'files/database.conf', content: 'database configuration' };
        const selected = { ...template, compose: { ...template.compose, publicFiles: [addition] } };
        const input = { template: selected, templateRef, source, current: repository, intent: 'add' as const, bindings: [binding] };
        expect(prepareDeploymentTemplateInstantiationV1(input).publicFiles).toEqual([...publicFiles, addition]);
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input,
            template: { ...selected, compose: { ...selected.compose,
                publicFiles: [{ ...publicFiles[0], content: 'unreviewed replacement' }] } },
        })).toThrowError(expect.objectContaining({ code: 'template_resource_conflict' }));
    });

    it('carries exact public files and merges upgrades without replacing hand edits', () => {
        const publicFiles = [{ path: 'files/app.conf', content: 'upstream=1' }];
        const selected = DeploymentTemplateV1Schema.parse({ ...template, compose: { ...template.compose, publicFiles } });
        expect(prepareDeploymentTemplateInstantiationV1({ template: selected, templateRef, source, bindings: [binding] }).publicFiles).toEqual(publicFiles);
        const existing = current();
        existing.content.bindings = [binding];
        existing.content.template = { templateRef, services: ['db'], definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } };
        if (existing.content.definition.kind !== 'stored') throw new Error('Expected stored source');
        existing.content.definition.publicFiles = [{ path: 'files/app.conf', content: 'local=1' }, { path: 'files/local.conf', content: 'keep' }];
        const nextRef = { ...templateRef, version: '2' };
        const input = { template: selected, templateRef: nextRef, source, bindings: [], current: { ...existing,
            source: { ...existing.source, services: { ...existing.source.services, ...source.services }, volumes: source.volumes },
            baseline: { templateRef, source, publicFiles } } };
        expect(prepareDeploymentTemplateInstantiationV1(input).publicFiles).toEqual(existing.content.definition.publicFiles);
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, template: { ...selected, compose: { ...selected.compose,
            publicFiles: [{ path: 'files/app.conf', content: 'upstream=2' }] } } }))
            .toThrowError(expect.objectContaining({ code: 'template_resource_conflict' }));
        const specialFile = { path: '__proto__', content: 'a public file' };
        const addedFile = { path: 'files/new.conf', content: 'upstream addition' };
        expect(prepareDeploymentTemplateInstantiationV1({ ...input,
            template: { ...selected, compose: { ...selected.compose, publicFiles: [...publicFiles, specialFile, addedFile] } },
            current: { ...input.current,
                content: { ...existing.content, definition: { ...existing.content.definition,
                    publicFiles: [...existing.content.definition.publicFiles, specialFile] } },
                baseline: { ...input.current.baseline, publicFiles: [...publicFiles, specialFile] } },
        }).publicFiles).toEqual([...existing.content.definition.publicFiles.slice(0, 1), specialFile,
            ...existing.content.definition.publicFiles.slice(1), addedFile]);
    });
    it('rejects public files that overwrite the Compose source or collide within the contained tree', () => {
        for (const publicFiles of [[{ path: 'compose.yaml', content: 'replace' }], [{ path: 'Compose.yaml', content: 'replace' }],
            [{ path: 'compose.yaml.', content: 'replace' }], [{ path: 'compose.yaml ', content: 'replace' }],
            [{ path: 'C:outside', content: '' }], [{ path: '../outside', content: '' }],
            [{ path: 'files/a', content: '' }, { path: 'files/a', content: 'duplicate' }],
            [{ path: 'files/a', content: '' }, { path: 'files/a/b', content: 'child' }]]) {
            expect(DeploymentTemplateV1Schema.safeParse({ ...template, compose: { ...template.compose, publicFiles } }).success).toBe(false);
        }
    });
    it('validates the bundled PostgreSQL resource through the host template contract', async () => {
        const raw: unknown = JSON.parse(await readFile(new URL('../../../plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
        if (!raw || typeof raw !== 'object' || !('apps' in raw) || !Array.isArray(raw.apps)) throw new Error('Expected packaged app catalog');
        const selected: unknown = raw.apps.find((entry: unknown) => !!entry && typeof entry === 'object' && 'itemId' in entry && entry.itemId === 'postgresql');
        if (!selected || typeof selected !== 'object' || !('app' in selected)) throw new Error('Expected PostgreSQL catalog item');
        const app = DeploymentTemplateV1Schema.parse(selected.app);
        expect(app).toMatchObject({ data: { engine: 'postgres', service: 'database', port: 5432,
            logicalBackup: { adapter: 'postgres-v1', database: 'DB_NAME', username: 'DB_USER' } },
        exports: {
            DATABASE_URL: { service: 'database', port: 5432, defaultExposure: 'internal',
                env: { DATABASE_URL: 'postgres://${DB_USER}:${DB_PASSWORD}@database:5432/${DB_NAME}' } },
            DIRECT_URL: { service: 'database', port: 5432, defaultExposure: 'internal',
                env: { DIRECT_URL: 'postgres://${DB_USER}:${DB_PASSWORD}@database:5432/${DB_NAME}' } },
        },
        loginFields: { username: 'DB_USER', password: 'DB_PASSWORD' } });
        expect(app.variables.find(variable => variable.key === 'DB_PASSWORD')).toMatchObject({ secret: true });
        expect(app.variables.find(variable => variable.key === 'DB_PASSWORD')?.default).toBeUndefined();
        expect(app.generatedSecrets).toMatchObject([{ key: 'DB_PASSWORD', profile: { kind: 'base64url-32-bytes' } }]);
        // Nothing publishes beyond the Machine's loopback; apps reach it over the Compose network or private exports.
        const services: Record<string, { ports?: { host_ip?: string }[] }> = JSON.parse(app.compose.document).services;
        expect(Object.values(services).flatMap(service => service.ports ?? []).every(port => port.host_ip === '127.0.0.1')).toBe(true);
    });

    it('offers PostgreSQL, MySQL, MariaDB, MongoDB and Redis as valid data templates, each on its own service', async () => {
        const raw: unknown = JSON.parse(await readFile(new URL('../../../plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
        if (!raw || typeof raw !== 'object' || !('apps' in raw) || !Array.isArray(raw.apps)) throw new Error('Expected packaged app catalog');
        const data = raw.apps.flatMap((entry: { app: unknown }) => {
            const data = DeploymentTemplateV1Schema.parse(entry.app).data;
            return data ? [data] : [];
        });
        expect(data.map(entry => entry?.engine)).toEqual(expect.arrayContaining(['postgres', 'mysql', 'mariadb', 'mongo', 'redis']));
        // Add places a template beside an existing stored Compose, so no two templates claim one service name.
        const services = data.map(entry => entry?.service);
        expect(new Set(services).size).toBe(services.length);
    });

    it.each([{ itemId: 'mariadb', engine: 'mariadb', port: 3306, connectionVariable: 'MARIADB_URL',
        logicalBackup: { adapter: 'mysql-v1', database: 'MARIADB_APP_DATABASE' } },
        { itemId: 'mongodb', engine: 'mongo', port: 27017, connectionVariable: 'DATABASE_URL',
        logicalBackup: { adapter: 'mongo-v1', database: 'MONGO_DATABASE' } }])(
        'prepares packaged $itemId beside an existing app with generated credentials and private connectivity', async ({ itemId, engine, port, connectionVariable, logicalBackup }) => {
            const raw: unknown = JSON.parse(await readFile(new URL('../../../plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
            if (!raw || typeof raw !== 'object' || !('apps' in raw) || !Array.isArray(raw.apps)) throw new Error('Expected packaged app catalog');
            const selected: unknown = raw.apps.find((entry: unknown) => !!entry && typeof entry === 'object' && 'itemId' in entry && entry.itemId === itemId);
            expect(selected).toBeDefined();
            if (!selected || typeof selected !== 'object' || !('app' in selected)) throw new Error('Expected catalog data variant');
            const app = DeploymentTemplateV1Schema.parse(selected.app);
            const selectedSource: Record<string, unknown> = JSON.parse(app.compose.document);
            const existing = current();
            const prepared = prepareDeploymentTemplateInstantiationV1({ template: app, templateRef: { ...templateRef, itemId },
                source: selectedSource, current: existing, intent: 'add', connectTo: { service: 'app' },
                bindings: app.generatedSecrets.map(secret => ({ purpose: 'variable', name: secret.key, phase: 'runtime',
                    source: { kind: 'generated', key: secret.key } })),
            });
            const stored = DeploymentEnvironmentContentV1Schema.parse({ ...existing.content, bindings: prepared.bindings.map(createDeploymentVariableBindingV1),
                definition: { ...existing.content.definition, kind: 'stored', document: prepared.document, profiles: prepared.profiles,
                    services: prepared.services, primaryService: prepared.primaryService },
                template: { ...prepared.template, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } },
            });
            const document = JSON.parse(prepared.document);
            expect(stored.template?.data).toEqual([expect.objectContaining({ engine, service: itemId, port })]);
            expect(document.services.app.image).toBe('app:1');
            expect(document.services.cache).toEqual(existing.source.services.cache);
            expect(document.services[itemId].ports).toBeUndefined();
            expect(document.services[itemId].volumes).not.toHaveLength(0);
            expect(document.services[itemId].healthcheck.test).not.toHaveLength(0);
            expect(prepared.generatedSecrets).not.toHaveLength(0);
            expect(app.variables.filter(variable => variable.secret).every(variable => variable.default === undefined)).toBe(true);
            expect(prepared.template.volumes).toEqual(app.volumes);
            expect(stored.template?.data?.[0]?.logicalBackup).toEqual(logicalBackup);
            expect(app.volumes.every(volume => volume.persistent && !volume.backup)).toBe(true);
            expect(document.services.app.environment[connectionVariable]).toContain(`@${itemId}:${port}/`);
            if (engine === 'mongo') expect(document.services.app.environment[connectionVariable]).toContain('authSource=admin');
        },
    );

    it('retains both database inventories when MySQL is added after PostgreSQL', () => {
        const health = [{ service: 'db', participates: false }];
        const postgres = prepareDeploymentTemplateInstantiationV1({ template: { ...template, health }, templateRef, source, bindings: [binding] });
        const existing = current();
        const content = DeploymentEnvironmentContentV1Schema.parse({ ...existing.content,
            definition: { ...existing.content.definition, document: postgres.document, services: postgres.services },
            template: { ...postgres.template, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } } });
        const mysqlSource = { services: { mysql: { image: 'mysql:8.4' } } };
        const mysql = DeploymentTemplateV1Schema.parse({ schemaVersion: 1, title: 'MySQL',
            compose: { document: JSON.stringify(mysqlSource), profiles: [], services: ['mysql'] },
            variables: [], generatedSecrets: [], domains: [], volumes: [],
            data: { engine: 'mysql', service: 'mysql', port: 3306, logicalBackup: { adapter: 'mysql-v1' } } });
        const prepared = prepareDeploymentTemplateInstantiationV1({ template: mysql,
            templateRef: { ...templateRef, itemId: 'mysql' }, source: mysqlSource, bindings: [],
            current: { content, source: JSON.parse(postgres.document) } });
        const stored = DeploymentEnvironmentContentV1Schema.parse({ ...content,
            template: { ...prepared.template, definition: content.template!.definition } });
        expect(JSON.parse(prepared.document).services).toEqual({ ...source.services, ...mysqlSource.services });
        expect(stored.template?.data).toEqual([template.data, mysql.data]);
        expect(stored.template?.services).toEqual(['db', 'mysql']);
        expect(stored.template?.health).toEqual(health);
        expect(stored.template?.volumes).toEqual(template.volumes);
    });

    it('adds a repeated database with independent service, volume, generated login and connection exports', () => {
        const repeatedSource = { ...source, services: { db: { ...source.services.db,
            environment: { ...source.services.db.environment, POSTGRES_DB: 'db' },
            healthcheck: { test: ['CMD-SHELL', 'pg_isready -d "$$POSTGRES_DB"'] } } } };
        const selected = DeploymentTemplateV1Schema.parse({ ...template, generatedSecrets: [{ key: 'DB_PASSWORD',
            purpose: 'database-password', label: 'Password', profile: { kind: 'base64url-32-bytes' } }] });
        const first = prepareDeploymentTemplateInstantiationV1({ template: selected, templateRef, source: repeatedSource, bindings: [binding] });
        expect(first.template.volumes).toEqual(selected.volumes);
        const content = DeploymentEnvironmentContentV1Schema.parse({ name: 'Databases', retainPreviousDeployments: 1,
            bindings: [binding], definition: { kind: 'stored', document: first.document, profiles: [], services: first.services,
                contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` },
            template: { ...first.template, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } } });
        const existing = { content, source: JSON.parse(first.document), baseline: { templateRef, source: repeatedSource } };
        const second = prepareDeploymentTemplateInstantiationV1({ template: selected, templateRef, source: repeatedSource,
            ...{ intent: 'add' as const }, current: existing,
            bindings: [] });
        const composed = JSON.parse(second.document);
        expect(Object.keys(composed.services)).toEqual(['db', 'db-2']);
        expect(composed.services.db).toEqual(repeatedSource.services.db);
        expect(composed.services['db-2'].environment.POSTGRES_PASSWORD).toBe('${DB_PASSWORD_2}');
        expect(composed.services['db-2'].environment.POSTGRES_DB).toBe('db');
        expect(composed.services['db-2'].healthcheck).toEqual(repeatedSource.services.db.healthcheck);
        expect(composed.services['db-2'].volumes).toEqual(['data-2:/var/lib/postgresql/data']);
        expect(Object.keys(composed.volumes)).toEqual(['data', 'data-2']);
        expect(second.template.volumes).toEqual([selected.volumes[0],
            { ...selected.volumes[0], id: 'data-2', service: 'db-2' }]);
        expect(second.generatedSecrets).toEqual([{ name: 'DB_PASSWORD_2', phase: 'runtime', key: 'DB_PASSWORD_2',
            profile: { kind: 'base64url-32-bytes' } }]);
        expect(second.template.data?.map(data => ({ service: data.service, password: data.variables?.password })))
            .toEqual([{ service: 'db', password: 'DB_PASSWORD' }, { service: 'db-2', password: 'DB_PASSWORD_2' }]);
        expect(second.template.exports?.database).toMatchObject({ service: 'db-2', env: {
            DATABASE_URL: 'postgres://app:${DB_PASSWORD_2}@db-2:5432/app', DIRECT_URL: 'postgres://app:${DB_PASSWORD_2}@db-2:5432/app',
        } });
        // An upgrade is still the existing service and credential when the caller does not request Add.
        const upgrade = prepareDeploymentTemplateInstantiationV1({ template: selected, templateRef, source: repeatedSource,
            current: existing, bindings: [] });
        expect(Object.keys(JSON.parse(upgrade.document).services)).toEqual(['db']);
        expect(upgrade.template.data).toEqual([template.data]);
        expect(upgrade.template.volumes).toEqual(selected.volumes);
        expect(upgrade.generatedSecrets).toEqual([]);
        expect(upgrade.bindings).toEqual([binding]);
        const removedVolumeMetadata = prepareDeploymentTemplateInstantiationV1({ template: { ...selected, volumes: [] },
            templateRef, source: repeatedSource, current: existing, bindings: [binding] });
        expect(removedVolumeMetadata.template.volumes).toBeUndefined();
    });

    it('reviews declared capacity shortfalls without refusing the attempt or inventing unavailable disk observations', () => {
        const declared = DeploymentTemplateV1Schema.parse({ ...template, minimumResources: { memoryBytes: 2048, freeDiskBytes: 4096 } });
        const input = { template: declared, templateRef, source, bindings: [binding] };
        const prepared = prepareDeploymentTemplateInstantiationV1({ ...input, targetResources: { sampledAt: 100, memoryBytes: 1024 } });
        expect(prepared).toMatchObject({ capacity: [
            { resource: 'memoryBytes', minimumBytes: 2048, observedBytes: 1024, observedAt: 100, state: 'shortfall' },
            { resource: 'freeDiskBytes', minimumBytes: 4096, observedBytes: null, observedAt: null, state: 'unknown' },
        ] });
        expect(prepared.document).toBe(JSON.stringify(source));
        expect(prepareDeploymentTemplateInstantiationV1({ ...input, targetResources: { sampledAt: 200, memoryBytes: 2048 } }))
            .toMatchObject({ capacity: [{ resource: 'memoryBytes', observedBytes: 2048, state: 'meetsMinimum' },
                { resource: 'freeDiskBytes', state: 'unknown' }] });
        expect(prepareDeploymentTemplateInstantiationV1({ ...input, targetResources: { sampledAt: 200, memoryBytes: 0 } }))
            .toMatchObject({ capacity: [{ resource: 'memoryBytes', observedBytes: 0, state: 'shortfall' },
                { resource: 'freeDiskBytes', state: 'unknown' }] });
        expect(prepareDeploymentTemplateInstantiationV1(input)).toMatchObject({ capacity: [
            { resource: 'memoryBytes', observedBytes: null, state: 'unknown' }, { resource: 'freeDiskBytes', state: 'unknown' },
        ] });
    });
    it('connects through uninterpolated exports and retains existing services, health, volumes and the exact secret ref', () => {
        const participation = [{ service: 'db', participates: false }];
        const input = { template: { ...template, health: participation }, templateRef, source, current: current(), bindings: [binding], connectTo: { service: 'app' } };
        const before = structuredClone(input);
        const prepared = prepareDeploymentTemplateInstantiationV1(input);
        const compose = JSON.parse(prepared.document);
        expect(compose.services).toHaveProperty('app');
        expect(compose.services.app.environment).toEqual(template.exports?.database?.env);
        expect(compose.services.app.depends_on).toEqual(['cache', 'db']);
        expect(compose.services.db).toEqual(source.services.db);
        expect(compose.services.cache).toEqual({ image: 'redis:7' });
        expect(compose.volumes).toEqual(source.volumes);
        expect(prepared.bindings).toEqual([binding]);
        expect(prepared.template).toMatchObject({ templateRef, data: [template.data], exports: template.exports, services: ['db'], health: participation });
        const stored = DeploymentEnvironmentContentV1Schema.parse({ ...input.current.content,
            template: { ...prepared.template, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } } });
        expect(stored.template?.health).toEqual(participation);
        expect(prepared.primaryService).toBe('app');
        expect(prepareDeploymentTemplateInstantiationV1(input)).toEqual(prepared);
        expect(input).toEqual(before);
    });

    it('requires independent explicit Replace choices for both existing connection keys', () => {
        const input = { template, templateRef, source, current: current({ DATABASE_URL: 'hand-set', DIRECT_URL: 'hand-set-direct' }),
            bindings: [binding], connectTo: { service: 'app' } };
        for (const [replace, keys] of [[[], ['DATABASE_URL', 'DIRECT_URL']], [['DATABASE_URL'], ['DIRECT_URL']]] as const) {
            expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, replace: [...replace] }))
                .toThrowError(expect.objectContaining({ code: 'template_binding_conflict', details: { service: 'app', keys } }));
        }
        const prepared = prepareDeploymentTemplateInstantiationV1({ ...input, replace: ['DATABASE_URL', 'DIRECT_URL'] });
        expect(JSON.parse(prepared.document).services.app.environment).toEqual(template.exports?.database?.env);
    });

    it('prepares the same repository-owned source for the existing PR writer without replacing its owner', () => {
        const existing = current();
        const repository = { ...existing, content: { ...existing.content, definition: { kind: 'repository' as const, ref: 'main',
            compose: { path: 'compose.yaml', profiles: ['prod'], services: ['app'], primaryService: 'app' } } } };
        const prepared = prepareDeploymentTemplateInstantiationV1({ template, templateRef, source, current: repository,
            bindings: [binding], connectTo: { service: 'app' } });
        expect(prepared.profiles).toEqual(['prod']);
        expect(prepared.services).toEqual(['app', 'db']);
        expect(prepared.primaryService).toBe('app');
        expect(JSON.parse(prepared.document).services.app.environment).toEqual(template.exports?.database?.env);
        expect(repository.content.definition).toMatchObject({ kind: 'repository', ref: 'main' });
    });

    it('rejects missing refs, literal secret values, and an undeclared generator', () => {
        const input = { template, templateRef, source };
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, bindings: [] })).toThrowError(expect.objectContaining({ code: 'template_variable_required' }));
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, bindings: [{ ...binding, source: { kind: 'value', value: 'plaintext' } }] }))
            .toThrowError(expect.objectContaining({ code: 'template_secret_reference_required' }));
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, bindings: [{ ...binding, source: { kind: 'generated', key: 'DB_PASSWORD' } }] }))
            .toThrowError(expect.objectContaining({ code: 'template_generator_undeclared', details: { key: 'DB_PASSWORD' } }));
    });

    it('leaves per-site fallbacks unbound unless the person supplies a value, and refuses a required neighbor', () => {
        const perSite = { ...source, services: { db: { ...source.services.db, environment: {
            ...source.services.db.environment, FIRST: '${X:-alpha}', SECOND: '${X:-beta}',
        } } } };
        const optional = DeploymentTemplateV1Schema.parse({ ...template, variables: [...template.variables,
            { key: 'X', label: 'X', required: false, secret: false, valueKind: 'string', sites: [
                { service: 'db', path: ['environment', 'FIRST'] }, { service: 'db', path: ['environment', 'SECOND'] },
            ] }] });
        const input = { template: optional, templateRef, source: perSite, bindings: [binding] };
        const omitted = prepareDeploymentTemplateInstantiationV1(input);
        expect(omitted.bindings).toEqual([binding]);
        expect(JSON.parse(omitted.document).services.db.environment).toEqual(perSite.services.db.environment);
        const explicit = { purpose: 'variable' as const, name: 'X', phase: 'runtime' as const,
            source: { kind: 'value' as const, value: 'chosen' } };
        expect(prepareDeploymentTemplateInstantiationV1({ ...input, bindings: [binding, explicit] }).bindings).toEqual([binding, explicit]);
        const required = { ...optional, variables: optional.variables.map(variable => variable.key === 'X' ? { ...variable, required: true } : variable) };
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, template: required })).toThrowError(
            expect.objectContaining({ code: 'template_variable_required', details: { key: 'X' } }));
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, template: required,
            bindings: [binding, { ...explicit, source: { kind: 'value', value: '   ' } }] })).toThrowError(
            expect.objectContaining({ code: 'template_variable_required', details: { key: 'X' } }));
    });

    it('defaults missing bindings to declared generation without generating bytes or replacing saved selections', () => {
        const generated = DeploymentTemplateV1Schema.parse({ ...template,
            generatedSecrets: [{ key: 'DB_PASSWORD', purpose: 'database-password', label: 'Password', profile: { kind: 'base64url-32-bytes' } }] });
        const prepared = prepareDeploymentTemplateInstantiationV1({ template: generated, templateRef, source,
            bindings: [] });
        expect(prepared.generatedSecrets).toEqual([{ name: 'DB_PASSWORD', phase: 'runtime', key: 'DB_PASSWORD', profile: { kind: 'base64url-32-bytes' } }]);
        expect(prepared.bindings).toEqual([]);
        expect(prepared.document).toBe(JSON.stringify(source));
        const selected = prepareDeploymentTemplateInstantiationV1({ template: generated, templateRef, source, bindings: [binding] });
        expect(selected.generatedSecrets).toEqual([]);
        expect(selected.bindings).toEqual([binding]);
        // A build value of the same name is another selection: the running service still gets its password.
        const build = createDeploymentSecretVariableBindingV1({ name: 'DB_PASSWORD', phase: 'build', resourceId: 'build-password', resourceRevision: 1 });
        const both = prepareDeploymentTemplateInstantiationV1({ template: generated, templateRef, source, bindings: [build] });
        expect(both.generatedSecrets).toEqual(prepared.generatedSecrets);
        expect(both.bindings).toEqual([build]);
        expect(prepareDeploymentTemplateInstantiationV1({ template: generated, templateRef, source, bindings: [build, binding] }))
            .toMatchObject({ generatedSecrets: [], bindings: [build, binding] });
    });

    it.each(['db.example.test', 'qa-domain.localhost', 'xn--bcher-kva.example'])('derives domain host and URL values from admitted DNS hostname %s', hostname => {
        const withDomain = DeploymentTemplateV1Schema.parse({ ...template,
            domains: [{ key: 'console', service: 'db', containerPort: 8080, protocol: 'https', required: true, path: '/console',
                healthCheck: { path: '/ready', expectStatus: 204 } }],
            variables: [...template.variables, ...(['domainHost', 'domainUrl'] as const).map(kind => ({
                key: kind, label: kind, required: true, valueKind: 'string', secret: false,
                valueFrom: { kind, domainKey: 'console' }, sites: [{ service: 'db', path: ['environment', kind] }],
            }))] });
        const prepared = prepareDeploymentTemplateInstantiationV1({ template: withDomain, templateRef, source,
            bindings: [binding], domainBindings: [{ templateDomainId: 'console', hostname }] });
        expect(prepared.bindings.find(binding => binding.name === 'domainHost')?.source)
            .toEqual({ kind: 'value', value: hostname });
        expect(prepared.bindings.find(binding => binding.name === 'domainUrl')?.source)
            .toEqual({ kind: 'value', value: `https://${hostname}/console` });
    });

    it('keeps a catalog app address and its variable during an upgrade', () => {
        const selected = DeploymentTemplateV1Schema.parse({ ...template,
            domains: [{ key: 'console', service: 'db', containerPort: 8080, protocol: 'https', required: true,
                healthCheck: { path: '/ready', expectStatus: 204 } }],
            variables: [...template.variables, { key: 'CONSOLE_URL', label: 'Console URL', required: true, valueKind: 'string',
                secret: false, valueFrom: { kind: 'domainUrl', domainKey: 'console' },
                sites: [{ service: 'db', path: ['environment', 'CONSOLE_URL'] }] }] });
        const input = { template: selected, templateRef, source, bindings: [binding] };
        expect(() => prepareDeploymentTemplateInstantiationV1(input)).toThrowError(expect.objectContaining({
            code: 'template_domain_required',
        }));
        const initial = prepareDeploymentTemplateInstantiationV1({ ...input,
            domainBindings: [{ templateDomainId: 'console', hostname: 'db.example.test' }] });
        const existing = current();
        const content = { ...existing.content, bindings: [...initial.bindings], template: { ...initial.template,
            definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } } };
        const prepared = prepareDeploymentTemplateInstantiationV1({ ...input, templateRef: { ...templateRef, version: '2' }, bindings: [],
            current: { content, source: JSON.parse(initial.document), baseline: { templateRef, source } } });
        expect(prepared.domains).toEqual([]);
        expect(prepared.bindings).toEqual(initial.bindings);
    });

    it.each(['not a host', 'x{env.X}.com', 'x{env.x}.com', 'x\".com', "x'.com", 'x`.com', 'x$.com', 'x_.com', '-x.com', 'x-.com', 'x..com', 'bücher.example', 'x.com\n'])('refuses non-DNS template hostname %s with the affected address field and reason', hostname => {
        const withDomain = DeploymentTemplateV1Schema.parse({ ...template,
            domains: [{ key: 'console', service: 'db', containerPort: 8080, protocol: 'https', required: true, path: '/console',
                healthCheck: { path: '/ready', expectStatus: 204 } }] });
        expect(() => prepareDeploymentTemplateInstantiationV1({ template: withDomain, templateRef, source,
            bindings: [binding], domainBindings: [{ templateDomainId: 'console', hostname }] }))
            .toThrowError(expect.objectContaining({ code: 'template_domain_invalid',
                details: { key: 'console', field: 'hostname', reason: 'invalid_hostname' } }));
    });

    it.each([false, true])('refuses undeclared Domain bindings, including mixed selections: %s', includeKnown => {
        const withDomain = DeploymentTemplateV1Schema.parse({ ...template, domains: [{ key: 'console', service: 'db',
            containerPort: 8080, protocol: 'https', required: false, healthCheck: { path: '/ready', expectStatus: 204 } }] });
        const domainBindings = [
            ...(includeKnown ? [{ templateDomainId: 'console', hostname: 'db.example.test' }] : []),
            { templateDomainId: 'unknown', hostname: 'unused.example.test' },
        ];
        expect(() => prepareDeploymentTemplateInstantiationV1({ template: withDomain, templateRef, source,
            bindings: [binding], domainBindings }))
            .toThrowError(expect.objectContaining({ code: 'template_domain_unknown', details: { key: 'unknown' } }));
    });

    it('refuses selected TCP routes while preserving unselected optional declarations', () => {
        const withDomain = DeploymentTemplateV1Schema.parse({ ...template, domains: [{ key: 'database', service: 'db',
            containerPort: 5432, protocol: 'tcp', required: false, healthCheck: { path: '/ready', expectStatus: 204 } }] });
        const input = { template: withDomain, templateRef, source, bindings: [binding] };
        expect(prepareDeploymentTemplateInstantiationV1(input).domains).toEqual([]);
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input,
            domainBindings: [{ templateDomainId: 'database', hostname: 'db.example.test' }] }))
            .toThrowError(expect.objectContaining({ code: 'template_needs_review' }));
    });

    it('requires Replace before planning a generated replacement of an existing credential', () => {
        const generated = DeploymentTemplateV1Schema.parse({ ...template,
            generatedSecrets: [{ key: 'DB_PASSWORD', purpose: 'database-password', label: 'Password', profile: { kind: 'base64url-32-bytes' } }] });
        const existing = current();
        existing.content.bindings = [binding];
        const input = { template: generated, templateRef, source, current: existing,
            bindings: [{ ...binding, source: { kind: 'generated' as const, key: 'DB_PASSWORD' } }] };
        expect(() => prepareDeploymentTemplateInstantiationV1(input))
            .toThrowError(expect.objectContaining({ code: 'template_binding_conflict' }));
        expect(prepareDeploymentTemplateInstantiationV1({ ...input, replace: ['DB_PASSWORD'] }).generatedSecrets)
            .toEqual([{ name: 'DB_PASSWORD', phase: 'runtime', key: 'DB_PASSWORD', profile: { kind: 'base64url-32-bytes' } }]);
    });

    it('reviews a newer pinned catalog occurrence while preserving hand edits and the existing secret ref', () => {
        const existing = current();
        existing.content.bindings = [binding];
        existing.content.template = { templateRef, services: ['db'], definition: {
            kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}`,
        } };
        const selectedRef = DeploymentTemplateRefV1Schema.parse({ ...templateRef, version: '2',
            ref: { kind: 'content', digest: `sha256:${'c'.repeat(64)}` } });
        const { healthcheck: _oldHealthcheck, ...nextService } = source.services.db;
        const next = { ...source, services: { db: { ...nextService, image: 'postgres:18' } } };
        const input = { template, templateRef: selectedRef, source: next, bindings: [], current: { ...existing,
            source: { services: { ...existing.source.services, db: { ...source.services.db,
                environment: { ...source.services.db.environment, TZ: 'Europe/Amsterdam' } } }, volumes: source.volumes },
            baseline: { templateRef, source },
        } };
        const before = structuredClone(input);
        const prepared = prepareDeploymentTemplateInstantiationV1(input);
        const { healthcheck: _removedHealthcheck, ...localService } = input.current.source.services.db;
        expect(JSON.parse(prepared.document).services).toEqual({ ...input.current.source.services,
            db: { ...localService, image: 'postgres:18' } });
        expect(prepared.bindings).toEqual([binding]);
        expect(prepared.generatedSecrets).toEqual([]);
        expect(prepared.template.templateRef).toEqual(selectedRef);
        expect(input).toEqual(before);
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, current: { ...input.current,
            source: { ...input.current.source, services: { ...input.current.source.services,
                db: { ...input.current.source.services.db, image: 'hand-edited:1' } } },
        } })).toThrowError(expect.objectContaining({ code: 'template_service_conflict' }));
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, current: { ...input.current,
            baseline: { templateRef: selectedRef, source },
        } })).toThrowError(expect.objectContaining({ code: 'template_changed' }));
        expect(() => prepareDeploymentTemplateInstantiationV1({ ...input, current: { ...input.current,
            baseline: undefined,
        } })).toThrowError(expect.objectContaining({ code: 'template_source_unavailable' }));
    });

    it('refuses missing descriptor services and existing service collisions instead of overriding either definition', () => {
        expect(() => prepareDeploymentTemplateInstantiationV1({ template, templateRef, source: { services: {} }, bindings: [binding] }))
            .toThrowError(expect.objectContaining({ code: 'template_needs_review' }));
        for (const foreign of [
            { ...template, compose: { ...template.compose, primaryService: 'missing' } },
            { ...template, health: [{ service: 'missing', participates: true }] },
        ]) expect(() => prepareDeploymentTemplateInstantiationV1({ template: foreign, templateRef, source, bindings: [binding] }))
            .toThrowError(expect.objectContaining({ code: 'template_needs_review' }));
        const existing = current();
        const colliding = { ...existing, source: { services: { ...existing.source.services, db: { image: 'foreign:1' } } } };
        expect(() => prepareDeploymentTemplateInstantiationV1({ template, templateRef, source, current: colliding, bindings: [binding] }))
            .toThrowError(expect.objectContaining({ code: 'template_service_conflict' }));
    });
});

async function packagedPostgres() {
    const raw: unknown = JSON.parse(await readFile(new URL('../../../plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8'));
    if (!raw || typeof raw !== 'object' || !('apps' in raw) || !Array.isArray(raw.apps)) throw new Error('Expected packaged app catalog');
    const selected: unknown = raw.apps.find((entry: unknown) => !!entry && typeof entry === 'object' && 'itemId' in entry && entry.itemId === 'postgresql');
    if (!selected || typeof selected !== 'object' || !('app' in selected)) throw new Error('Expected PostgreSQL catalog item');
    return DeploymentTemplateV1Schema.parse(selected.app);
}
function preparePostgres(app: DeploymentTemplateV1, options: Readonly<{ companions?: string[]; existing?: ReturnType<typeof current>; connect?: false }> = {}) {
    return prepareDeploymentTemplateInstantiationV1({ template: app, templateRef: { ...templateRef, itemId: 'postgresql' },
        source: JSON.parse(app.compose.document), current: options.existing ?? current(), intent: 'add',
        ...(options.connect === false ? {} : { connectTo: { service: 'app' } }),
        ...(options.companions ? { companions: options.companions } : {}),
        bindings: app.generatedSecrets.map(secret => ({ purpose: 'variable', name: secret.key, phase: 'runtime',
            source: { kind: 'generated', key: secret.key } })) });
}

function savePostgresPreparation(
    prepared: PreparedDeploymentTemplateInstantiationV1,
    previous = current().content,
) {
    const provenanceDefinition = { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } as const;
    const bindings = applyEnvironmentSecretBindingsPatchV1(previous.bindings, { set: prepared.bindings, remove: [] }, () => crypto.randomUUID());
    const content = DeploymentEnvironmentContentV1Schema.parse({ ...previous, bindings,
        definition: { ...provenanceDefinition, document: prepared.document, services: prepared.services,
            profiles: prepared.profiles, primaryService: prepared.primaryService },
        template: { ...prepared.template, definition: provenanceDefinition } });
    return { content, source: JSON.parse(prepared.document) };
}

function preparePostgresUpdate(
    input: DeploymentTemplateInstantiationPreparationInputV1,
    existing: ReturnType<typeof savePostgresPreparation>,
) {
    const recorded = resolveDeploymentTemplateInstantiationBaselineRefV1({ ...input, current: existing });
    const compose = existing.content.template!.compose!;
    return prepareDeploymentTemplateInstantiationV1({ ...input,
        current: { ...existing, ...(recorded ? { baseline: {
            templateRef: recorded, source: JSON.parse(compose.document), publicFiles: compose.publicFiles,
        } } : {}) },
    });
}

describe('PostgreSQL catalog updates', () => {
    it('refuses a new fixed volume that would alias a private volume in a pinned installation', () => {
        const input = { template, templateRef, source, bindings: [binding] };
        const first = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1(input));
        const installed = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1({
            ...input, intent: 'add', current: first,
        }), first.content);
        expect(installed.content.template?.installation?.ordinal).toBe(2);

        expect(() => preparePostgresUpdate({
            ...input, bindings: [], templateRef: { ...templateRef, version: '2' },
            source: {
                services: { db: { ...source.services.db, volumes: [...source.services.db.volumes, 'data-2:/archive'] } },
                volumes: { data: {}, 'data-2': { external: true } },
            },
        }, installed)).toThrowError(expect.objectContaining({ code: 'template_resource_conflict' }));
    });

    it('previews and saves the next image on database-2, preserving the identical incumbent, local edits and saved bindings', async () => {
        const app = await packagedPostgres();
        const originalRef = { ...templateRef, itemId: 'postgresql' };
        const input = { template: app, templateRef: originalRef, source: JSON.parse(app.compose.document), bindings: [binding] };
        const first = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1(input));
        const secondBinding = createDeploymentSecretVariableBindingV1({ name: binding.name, phase: binding.phase,
            resourceId: 'second-password', resourceRevision: 2 });
        const added = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1({ ...input, intent: 'add',
            current: first, bindings: [secondBinding], volumeBindings: [{ templateVolumeId: app.volumes[0]!.id, source: 'second-data' }] }),
        first.content);
        const incumbent = first.source.services.database;
        expect(added.source.services.database).toEqual(incumbent);
        expect(added.source.services['database-2'].image).toBe(incumbent.image);
        added.source.services['database-2'].environment.TZ = 'Europe/Amsterdam';
        const expected = { ...added.source.services, 'database-2': { ...added.source.services['database-2'], image: 'postgres:18' } };
        const nextSource = JSON.parse(app.compose.document);
        nextSource.services.database.image = 'postgres:18';
        const update = { ...input, bindings: [], source: nextSource,
            templateRef: { ...originalRef, version: '2' } };
        const preview = preparePostgresUpdate(update, added);
        expect(JSON.parse(preview.document).services).toEqual(expected);
        expect(preview.bindings).toEqual(added.content.bindings.filter(binding => binding.purpose === 'variable' && binding.name.endsWith('_2')));
        expect(preview.bindings).toContainEqual(expect.objectContaining({ name: 'DB_PASSWORD_2', source: secondBinding.source }));
        const saved = savePostgresPreparation(preparePostgresUpdate(update, added), added.content);
        expect(saved.source.services).toEqual(expected);
        expect(saved.source.volumes).toEqual(added.source.volumes);
        expect(saved.content.bindings).toEqual(added.content.bindings);
        expect(saved.content.template?.data?.map(data => data.service)).toEqual(['database', 'database-2']);

        // A later update still finds the installation after the original service leaves Compose.
        const { database: _removed, ...remainingServices } = saved.source.services;
        const nextImage = 'postgres:19';
        const later = preparePostgresUpdate({ ...update, templateRef: { ...originalRef, version: '3' },
            source: { ...nextSource, services: { ...nextSource.services, database: { ...nextSource.services.database, image: nextImage } } } },
        { ...saved, source: { ...saved.source, services: remainingServices } });
        expect(JSON.parse(later.document).services).toEqual({
            'database-2': { ...expected['database-2'], image: nextImage },
        });

        const ambiguous = { ...added, content: { ...added.content, template: {
            templateRef: originalRef, compose: app.compose, services: added.content.template!.services,
            definition: added.content.template!.definition,
        } } };
        expect(() => preparePostgresUpdate(update, ambiguous)).toThrowError(expect.objectContaining({ code: 'template_needs_review' }));
    });

    it('saves an installed PgBouncer and its selector, then removes both when explicitly deselected', async () => {
        const app = await packagedPostgres();
        const originalRef = { ...templateRef, itemId: 'postgresql' };
        const input = { template: app, templateRef: originalRef, source: JSON.parse(app.compose.document), bindings: [binding] };
        const installed = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1({ ...input, companions: ['pgbouncer'] }));
        const update = { ...input, bindings: [], templateRef: { ...originalRef, version: '2' } };
        const kept = savePostgresPreparation(preparePostgresUpdate(update, installed), installed.content);
        expect(kept.source.services).toEqual(installed.source.services);
        expect(kept.content.definition).toMatchObject({ services: ['database', 'pgbouncer'] });
        expect(kept.source.secrets).toEqual(installed.source.secrets);

        const removed = savePostgresPreparation(preparePostgresUpdate({ ...update, companions: [] }, kept), kept.content);
        expect(removed.source.services).toEqual({ database: kept.source.services.database });
        expect(removed.content.definition).toMatchObject({ services: ['database'] });
        expect(removed.source.secrets).toBeUndefined();

        // A service the person adds separately must not become owned by a later catalog update.
        const locallyRestored = { ...removed, source: { ...removed.source,
            services: { ...removed.source.services, pgbouncer: installed.source.services.pgbouncer } } };
        expect(() => preparePostgresUpdate({ ...update, companions: ['pgbouncer'] }, locallyRestored))
            .toThrowError(expect.objectContaining({ code: 'template_service_conflict' }));
    });

    it('updates and removes only the suffixed PgBouncer while retaining the all-services selection', async () => {
        const app = await packagedPostgres();
        const originalRef = { ...templateRef, itemId: 'postgresql' };
        const input = { template: app, templateRef: originalRef, source: JSON.parse(app.compose.document),
            bindings: [binding], companions: ['pgbouncer'] };
        const first = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1(input));
        if (first.content.definition.kind === 'stored') first.content.definition.services = [];
        const secondBinding = createDeploymentSecretVariableBindingV1({ name: binding.name, phase: binding.phase,
            resourceId: 'second-password', resourceRevision: 2 });
        const added = savePostgresPreparation(prepareDeploymentTemplateInstantiationV1({
            ...input, intent: 'add', current: first, bindings: [secondBinding],
        }), first.content);
        const { companions: _choice, ...implicitUpdate } = { ...input, bindings: [], templateRef: { ...originalRef, version: '2' } };
        implicitUpdate.source = structuredClone(input.source);
        implicitUpdate.source.services.pgbouncer.image = 'edoburu/pgbouncer:v1.26.0-p0';
        const kept = savePostgresPreparation(preparePostgresUpdate(implicitUpdate, added), added.content);
        expect(kept.source.services).toEqual({ ...added.source.services, 'pgbouncer-2': {
            ...added.source.services['pgbouncer-2'], image: implicitUpdate.source.services.pgbouncer.image,
        } });
        expect(kept.source.secrets).toEqual(added.source.secrets);

        const removed = savePostgresPreparation(preparePostgresUpdate({ ...implicitUpdate, companions: [] }, kept), kept.content);
        expect(removed.source.services).toEqual({
            database: kept.source.services.database, pgbouncer: kept.source.services.pgbouncer,
            'database-2': kept.source.services['database-2'],
        });
        expect(removed.content.definition).toMatchObject({ services: [] });
        expect(removed.source.secrets).toEqual({ pgbouncer_auth_file: kept.source.secrets.pgbouncer_auth_file });
    });
});

describe('PostgreSQL PgBouncer companion (P45-R37)', () => {
    it('adds nothing unless selected: the app keeps its direct connection and no pooler service or auth secret exists', async () => {
        const prepared = preparePostgres(await packagedPostgres());
        const document = JSON.parse(prepared.document);
        expect(document.services.pgbouncer).toBeUndefined();
        expect(document.secrets).toBeUndefined();
        expect(prepared.services).not.toContain('pgbouncer');
        expect(document.services.app.environment.DATABASE_URL).toBe('postgres://${DB_USER}:${DB_PASSWORD}@database:5432/${DB_NAME}');
    });

    it('selected, pools the app through a pinned transaction/SCRAM companion with a P42-materialized protected auth_file from the same credential bindings', async () => {
        const app = await packagedPostgres();
        const prepared = preparePostgres(app, { companions: ['pgbouncer'] });
        const document = JSON.parse(prepared.document);
        const pooler = document.services.pgbouncer;
        expect(pooler.image).toMatch(/^edoburu\/pgbouncer:v1\.\d+\.\d+-p\d+$/u);
        expect(pooler.environment).toEqual({
            DB_HOST: '${DB_HOST}',
            DB_PORT: '${DB_PORT}',
            DB_NAME: '${DB_NAME}',
            DB_USER: '${DB_USER}',
            AUTH_TYPE: 'scram-sha-256',
            AUTH_FILE: '/etc/pgbouncer/userlist.txt',
            POOL_MODE: 'transaction',
            MAX_PREPARED_STATEMENTS: '200',
        });
        expect(pooler.environment.DATABASE_URL).toBeUndefined();
        expect(pooler.environment.DB_PASSWORD).toBeUndefined();
        expect(pooler.secrets).toEqual([{
            source: 'pgbouncer_auth_file',
            target: '/etc/pgbouncer/userlist.txt',
            uid: '70',
            gid: '70',
            mode: 0o600,
        }]);
        expect(document.secrets).toEqual({
            pgbouncer_auth_file: {
                environment: 'HAPPIER_PGBOUNCER_AUTH_FILE',
                'x-happier-pgbouncer-auth': { username: '${DB_USER}', password: '${DB_PASSWORD}' },
            },
        });
        expect(pooler.depends_on).toEqual({ database: { condition: 'service_healthy' } });
        expect(pooler.ports).toBeUndefined();
        expect(prepared.services).toEqual(expect.arrayContaining(['database', 'pgbouncer']));
        // The same generated password binding feeds both services; nothing new is generated.
        expect(prepared.generatedSecrets.map(secret => secret.key)).toEqual(['DB_PASSWORD']);
        expect(document.services.app.environment).toEqual(expect.objectContaining({
            DATABASE_URL: 'postgres://${DB_USER}:${DB_PASSWORD}@pgbouncer:5432/${DB_NAME}',
            DIRECT_URL: 'postgres://${DB_USER}:${DB_PASSWORD}@database:5432/${DB_NAME}' }));
        expect(prepared.template.exports).toEqual(expect.objectContaining({
            DATABASE_URL: expect.objectContaining({ service: 'pgbouncer', port: 5432 }),
            DIRECT_URL: expect.objectContaining({ service: 'database', port: 5432 }) }));
        // Query, dump/restore and the database card stay on Postgres, never the pooler.
        expect(prepared.template.data).toEqual([expect.objectContaining({ engine: 'postgres', service: 'database' })]);
        expect(DeploymentEnvironmentContentV1Schema.safeParse({ ...current().content,
            template: { ...prepared.template, definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` } } }).success).toBe(true);
    });

    it('a second Add renames the companion and its auth_file secret with its database and keeps each pooler on its own Postgres', async () => {
        const app = await packagedPostgres();
        const first = preparePostgres(app, { companions: ['pgbouncer'] });
        const existing = current();
        const occupied = { content: { ...existing.content, definition: { ...existing.content.definition, document: first.document,
            services: first.services } }, source: JSON.parse(first.document) };
        const prepared = preparePostgres(app, { companions: ['pgbouncer'], existing: occupied as ReturnType<typeof current>, connect: false });
        const second = JSON.parse(prepared.document);
        expect(second.services['pgbouncer-2'].environment).toEqual(expect.objectContaining({
            DB_HOST: '${DB_HOST_2}',
            DB_PORT: '${DB_PORT_2}',
            DB_NAME: '${DB_NAME_2}',
            DB_USER: '${DB_USER_2}',
            AUTH_FILE: '/etc/pgbouncer/userlist.txt',
        }));
        expect(second.services['pgbouncer-2'].secrets).toEqual([{
            source: 'pgbouncer_auth_file-2',
            target: '/etc/pgbouncer/userlist.txt',
            uid: '70',
            gid: '70',
            mode: 0o600,
        }]);
        expect(second.secrets['pgbouncer_auth_file-2']).toEqual({
            environment: 'HAPPIER_PGBOUNCER_AUTH_FILE',
            'x-happier-pgbouncer-auth': { username: '${DB_USER_2}', password: '${DB_PASSWORD_2}' },
        });
        expect(second.services['pgbouncer-2'].depends_on).toEqual({ 'database-2': { condition: 'service_healthy' } });
        // The endpoint binding must address the new database, just like its paired exports.
        expect(prepared.bindings).toContainEqual({ purpose: 'variable', name: 'DB_HOST_2', phase: 'runtime',
            source: { kind: 'value', value: 'database-2' } });
    });

    it('refuses an undeclared companion instead of ignoring it', async () => {
        expect(() => preparePostgres(template, { companions: ['pgbouncer'] }))
            .toThrowError(expect.objectContaining({ code: 'template_companion_unknown' }));
    });
});

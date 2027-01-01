import { isRecord } from '@/plugins/runtime/lifecycle/utils';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createContext, Script } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginDynamicResourceInvocationOptionsV1 } from '@happier-dev/plugin-sdk/resources';

import type { ResolvedContributionRegistry, ResolvedResourceContribution } from '@/plugins/projection/registry/types';
import { resolveBuiltInContributions } from '@/plugins/projection/registry/resolveBuiltInContributions';
import type { ImmutablePluginGenerationRecord } from '@/plugins/store/registry/generationStore';

import {
    MAX_PLUGIN_RESOURCE_BYTES,
    createRetainedRunnerPluginResources,
    createStablePluginResourcesOwner,
    createStableRetainedPluginResourcesOwner,
} from './resources';

const roots: string[] = [];

afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function digest(bytes: Uint8Array): `sha256:${string}` {
    return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

async function fixture(pluginId: string, localId = 'shared', bytes = Buffer.from('hello')) {
    const rootPath = await mkdtemp(join(tmpdir(), 'happier-resource-'));
    roots.push(rootPath);
    await mkdir(join(rootPath, 'resources'));
    const relativePath = `resources/${localId}.txt`;
    await writeFile(join(rootPath, relativePath), bytes);
    const contribution: ResolvedResourceContribution = {
        provenance: 'external',
        source: { kind: 'archive' },
        pluginId,
        pluginRootPath: rootPath,
        manifestPath: join(rootPath, '.happier-plugin/plugin.json'),
        daemonEntryPath: null,
        sourceSpec: {
            kind: 'archive', locator: `${pluginId}.tgz`, trustPolicy: 'prompt', installPolicy: 'copy',
        },
        definition: {
            kindVersion: 1,
            id: localId,
            type: 'prompt',
            path: relativePath,
            digest: digest(bytes),
            contentType: 'text/plain',
        },
    };
    const file: ImmutablePluginGenerationRecord['files'][number] = {
        relativePath,
        byteLength: bytes.byteLength,
    };
    return { rootPath, relativePath, contribution, file, bytes };
}

function registry(resources: readonly ResolvedResourceContribution[]): Pick<ResolvedContributionRegistry, 'resources'> {
    return { resources };
}

describe('stable plugin resources owner', () => {
    it('reads declared packaged paths beyond the former host-local inventory ceiling', async () => {
        const resource = await fixture('acme.long-path', 'prompt');
        const relativePath = `${Array.from({ length: 12 }, (_, index) => `segment-${index}-${'a'.repeat(40)}`).join('/')}/prompt.txt`;
        await mkdir(join(resource.rootPath, relativePath, '..'), { recursive: true });
        await writeFile(join(resource.rootPath, relativePath), resource.bytes);
        const owner = await createStablePluginResourcesOwner({
            registry: registry([{ ...resource.contribution,
                definition: { ...resource.contribution.definition, path: relativePath },
            }]),
            generations: new Map([['acme.long-path', {
                pluginId: 'acme.long-path', immutableGenerationId: 'long-path', rootPath: resource.rootPath,
                files: [{ relativePath, byteLength: resource.bytes.byteLength }],
            }]]),
        });
        const service = owner.bind({ pluginId: 'acme.long-path', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        expect(Buffer.from((await service.read('prompt')).bytes)).toEqual(resource.bytes);
    });

    it('admits retained packaged Resources with dot-prefixed declaration paths', async () => {
        const resource = await fixture('acme.retained-paths', 'prompt');
        const owner = await createStableRetainedPluginResourcesOwner({
            sourceIdentity: 'retained-paths',
            pluginId: resource.contribution.pluginId!,
            rootPath: resource.rootPath,
            declarations: [
                { id: 'prefixed', kind: 'prompt', contentType: 'text/plain', path: `./${resource.relativePath}` },
            ],
        });
        const service = owner.bind({
            pluginId: resource.contribution.pluginId!,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        expect(Buffer.from((await service.read('prefixed')).bytes)).toEqual(resource.bytes);
    });

    it('normalizes the initial archive candidate resource set when that fixture declares no resources', async () => {
        const builtIns = resolveBuiltInContributions();
        // The public-handoff archive fixture contributes an Agent but no
        // resources. Candidate construction therefore retains only these
        // first-party declarations, after the runtime replaces each root with
        // its committed immutable-occurrenceId root.
        const candidateResources = (builtIns.resources ?? []).map((resource) => {
            if (!resource.pluginId) throw new Error('Expected bundled resource plugin identity');
            return Object.freeze({
                ...resource,
                pluginRootPath: `/candidate-generations/${resource.pluginId}`,
            });
        });

        await expect(createStablePluginResourcesOwner({
            registry: registry(candidateResources),
            generations: new Map([[
                'acme.public-handoff-agent',
                {
                    pluginId: 'acme.public-handoff-agent',
                    immutableGenerationId: 'agent-g',
                    rootPath: '/candidate-generations/acme.public-handoff-agent',
                    files: [],
                },
            ]]),
        })).rejects.toMatchObject({ code: 'plugin_resource_generation_invalid' });
    });

    it('does not require a retired manifest digest from a resolved resource declaration', async () => {
        const resource = resolveBuiltInContributions().resources?.find((candidate) => (
            candidate.pluginId === 'happier.inspector' && candidate.definition.id === 'brand-icon'
        ));
        if (!resource) throw new Error('Expected a bundled resource fixture');
        expect(resource).not.toHaveProperty('manifestDigest');

        await expect(createStablePluginResourcesOwner({
            registry: registry([resource]),
            generations: new Map(),
        })).rejects.toMatchObject({ code: 'plugin_resource_generation_invalid' });
    });

    it('derives a bundled resource digest from its exact declared file when the occurrenceId inventory is structural', async () => {
        const resource = resolveBuiltInContributions().resources?.find((candidate) => (
            candidate.pluginId === 'happier.inspector' && candidate.definition.id === 'brand-icon'
        ));
        if (!resource?.pluginId || !resource.pluginRootPath || !resource.definition.path) {
            throw new Error('Expected a bundled packaged resource fixture');
        }
        const rootPath = resource.pluginRootPath;
        const committedResource = { ...resource, pluginRootPath: rootPath };
        const bytes = await readFile(join(rootPath, resource.definition.path));
        const owner = await createStablePluginResourcesOwner({
            registry: registry([committedResource]),
            generations: new Map([[
                resource.pluginId,
                {
                    pluginId: resource.pluginId,
                    immutableGenerationId: 'bundled-structural',
                    rootPath,
                    files: [{
                        relativePath: resource.definition.path,
                        byteLength: bytes.byteLength,
                    }],
                },
            ]]),
        });

        const service = owner.bind({
            pluginId: resource.pluginId,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        expect(service.describe(resource.definition.id)).toMatchObject({
            digest: digest(bytes),
            size: bytes.byteLength,
        });
        await expect(service.read(resource.definition.id)).resolves.toMatchObject({
            digest: digest(bytes),
            bytes: new Uint8Array(bytes),
        });
    });

    it('serves exact local ids from the current immutable occurrenceId with plugin isolation', async () => {
        const alpha = await fixture('acme.alpha');
        const beta = await fixture('acme.beta', 'shared', Buffer.from('beta'));
        const owner = await createStablePluginResourcesOwner({
            registry: registry([alpha.contribution, beta.contribution]),
            generations: new Map([
                ['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: alpha.rootPath, files: [alpha.file] }],
                ['acme.beta', { pluginId: 'acme.beta', immutableGenerationId: 'beta-7', rootPath: beta.rootPath, files: [beta.file] }],
            ]),
        });

        const alphaService = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        const betaService = owner.bind({
            pluginId: 'acme.beta', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });

        const descriptor = alphaService.describe('shared');
        expect(descriptor).toEqual({
            id: 'shared', kind: 'prompt', contentType: 'text/plain', digest: digest(alpha.bytes), size: 5,
        });
        expect(Object.isFrozen(descriptor)).toBe(true);
        const firstRead = await alphaService.read('shared');
        expect(Object.isFrozen(firstRead)).toBe(true);
        firstRead.bytes[0] = 'X'.charCodeAt(0);
        expect(Buffer.from((await alphaService.read('shared')).bytes).toString()).toBe('hello');
        expect(Buffer.from((await betaService.read('shared')).bytes).toString()).toBe('beta');
        expect(() => alphaService.describe('acme.beta/shared')).toThrowError(expect.objectContaining({ code: 'plugin_resource_not_found' }));
        expect(() => alphaService.describe('__proto__')).toThrowError(expect.objectContaining({ code: 'plugin_resource_not_found' }));
    });

    it('binds and retires resource access by each exact immutable contribution occurrenceId', async () => {
        const alpha = await fixture('acme.alpha');
        const beta = await fixture('acme.beta');
        const owner = await createStablePluginResourcesOwner({
            registry: { resources: [alpha.contribution, beta.contribution] },
            generations: new Map([
                ['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: alpha.rootPath, files: [alpha.file] }],
                ['acme.beta', { pluginId: 'acme.beta', immutableGenerationId: 'beta-7', rootPath: beta.rootPath, files: [beta.file] }],
            ]),
        });

        const alphaService = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        const betaService = owner.bind({
            pluginId: 'acme.beta', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });

        owner.retirePlugin('acme.alpha');
        expect(() => alphaService.describe('shared')).toThrowError(expect.objectContaining({ code: 'plugin_generation_stale' }));
        expect(Buffer.from((await betaService.read('shared')).bytes)).toEqual(beta.bytes);
    });

    it('accepts the measured official SDK closure admitted by the immutable occurrenceId owner', async () => {
        const value = await fixture('acme.sdk-closure');
        const files: ImmutablePluginGenerationRecord['files'] = [
            value.file,
            ...Array.from({ length: 6_355 }, (_, index) => ({
                relativePath: `node_modules/sdk/file-${String(index).padStart(4, '0')}.js`,
                byteLength: 0,
            })),
        ];

        const owner = await createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.sdk-closure', {
                pluginId: 'acme.sdk-closure',
                immutableGenerationId: 'sdk-closure-1',
                rootPath: value.rootPath,
                files,
            }]]),
        });

        expect(owner.hasPlugin('acme.sdk-closure')).toBe(true);
    });

    it('enforces per-read byte bounds without treating sequential resource sizes as retained memory', async () => {
        const exact = await fixture('acme.alpha');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([exact.contribution]),
            generations: new Map([['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: exact.rootPath, files: [exact.file] }]]),
        });
        const service = owner.bind({ pluginId: 'acme.alpha', signal: new AbortController().signal, isOccurrenceCurrent: () => true });

        expect(Buffer.from((await service.read('shared', { maxBytes: exact.bytes.byteLength })).bytes)).toEqual(exact.bytes);
        await expect(service.read('shared', { maxBytes: exact.bytes.byteLength - 1 })).rejects.toMatchObject({ code: 'plugin_resource_too_large' });
        await expect(service.read('shared', { maxBytes: -1 })).rejects.toMatchObject({ code: 'plugin_resource_limit_invalid' });

        const empty = await fixture('acme.empty', 'empty', Buffer.alloc(0));
        const emptyOwner = await createStablePluginResourcesOwner({
            registry: registry([empty.contribution]),
            generations: new Map([['acme.empty', {
                pluginId: 'acme.empty', immutableGenerationId: 'empty-1', rootPath: empty.rootPath, files: [empty.file],
            }]]),
        });
        const emptyService = emptyOwner.bind({
            pluginId: 'acme.empty', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        await expect(emptyService.read('empty', { maxBytes: 0 })).resolves.toMatchObject({ bytes: new Uint8Array() });

        const oversized = await fixture('acme.oversized', 'large', Buffer.alloc(1));
        await truncate(
            join(oversized.rootPath, oversized.relativePath),
            MAX_PLUGIN_RESOURCE_BYTES + 1,
        );
        await expect(createStablePluginResourcesOwner({
            registry: registry([{
                ...oversized.contribution,
                definition: {
                    ...oversized.contribution.definition,
                    digest: undefined,
                },
            }]),
            generations: new Map([['acme.oversized', {
                pluginId: 'acme.oversized', immutableGenerationId: 'oversized-8', rootPath: oversized.rootPath,
                files: [{ ...oversized.file, byteLength: MAX_PLUGIN_RESOURCE_BYTES + 1 }],
            }]]),
        })).rejects.toMatchObject({ code: 'plugin_resource_capacity_exceeded' });

        const aggregateContributions: ResolvedResourceContribution[] = [];
        const aggregateGenerations = new Map<string, { pluginId: string; immutableGenerationId: string; rootPath: string; files: ImmutablePluginGenerationRecord['files'] }>();
        for (let index = 0; index < 5; index += 1) {
            const item = await fixture(`acme.aggregate-${index}`, `item-${index}`, Buffer.from('x'));
            await truncate(join(item.rootPath, item.relativePath), MAX_PLUGIN_RESOURCE_BYTES);
            aggregateContributions.push({
                ...item.contribution,
                definition: { ...item.contribution.definition, digest: undefined },
            });
            aggregateGenerations.set(`acme.aggregate-${index}`, {
                pluginId: `acme.aggregate-${index}`, immutableGenerationId: `aggregate-${index}`, rootPath: item.rootPath,
                files: [{ ...item.file, byteLength: MAX_PLUGIN_RESOURCE_BYTES }],
            });
        }
        const aggregateOwner = await createStablePluginResourcesOwner({
            registry: registry(aggregateContributions),
            generations: aggregateGenerations,
        });
        const lastService = aggregateOwner.bind({
            pluginId: 'acme.aggregate-4', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        expect(lastService.describe('item-4').size).toBe(MAX_PLUGIN_RESOURCE_BYTES);
        expect((await lastService.read('item-4')).bytes.byteLength).toBe(MAX_PLUGIN_RESOURCE_BYTES);
    });

    it('rechecks containment, declared file identity, size, and digest on every read', async () => {
        const value = await fixture('acme.alpha');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: value.rootPath, files: [value.file] }]]),
        });
        const service = owner.bind({ pluginId: 'acme.alpha', signal: new AbortController().signal, isOccurrenceCurrent: () => true });

        await writeFile(join(value.rootPath, value.relativePath), 'HELLO');
        await expect(service.read('shared')).rejects.toMatchObject({ code: 'plugin_resource_integrity_mismatch' });
        await writeFile(join(value.rootPath, value.relativePath), 'longer');
        await expect(service.read('shared')).rejects.toMatchObject({ code: 'plugin_resource_integrity_mismatch' });
    });

    it('rejects traversal, missing files, undeclared file paths, and symlink escapes with sanitized codes', async () => {
        const outsideRoot = await mkdtemp(join(tmpdir(), 'happier-resource-outside-'));
        roots.push(outsideRoot);
        const outsidePath = join(outsideRoot, 'outside.txt');
        await writeFile(outsidePath, 'outside');

        for (const [name, path, expectedCode] of [
            ['traversal', '../outside.txt', 'plugin_resource_path_denied'],
            ['missing', 'resources/missing.txt', 'plugin_resource_missing'],
            ['undeclared', 'resources/other.txt', 'plugin_resource_file_not_declared'],
        ] as const) {
            const value = await fixture(`acme.${name}`, name);
            if (name === 'missing') await rm(join(value.rootPath, path));
            if (name === 'undeclared') await writeFile(join(value.rootPath, path), 'present');
            const contribution = { ...value.contribution, definition: { ...value.contribution.definition, path } };
            await expect(createStablePluginResourcesOwner({
                registry: registry([contribution]),
                generations: new Map([[`acme.${name}`, { pluginId: `acme.${name}`, immutableGenerationId: `${name}-1`, rootPath: value.rootPath, files: [value.file] }]]),
            })).rejects.toMatchObject({ code: expectedCode });
        }

        const linked = await fixture('acme.linked');
        await rm(join(linked.rootPath, linked.relativePath));
        await symlink(outsidePath, join(linked.rootPath, linked.relativePath));
        await expect(createStablePluginResourcesOwner({
            registry: registry([linked.contribution]),
            generations: new Map([['acme.linked', { pluginId: 'acme.linked', immutableGenerationId: 'linked-1', rootPath: linked.rootPath, files: [linked.file] }]]),
        })).rejects.toMatchObject({ code: 'plugin_resource_path_denied' });
    });

    it('fences aborts and retired generations before and after asynchronous admission', async () => {
        const value = await fixture('acme.alpha');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: value.rootPath, files: [value.file] }]]),
        });
        let current = true;
        const parent = new AbortController();
        const service = owner.bind({ pluginId: 'acme.alpha', signal: parent.signal, isOccurrenceCurrent: () => current });
        const call = new AbortController();
        call.abort();
        await expect(service.read('shared', { signal: call.signal })).rejects.toMatchObject({ code: 'plugin_resource_aborted' });
        current = false;
        expect(() => service.describe('shared')).toThrowError(expect.objectContaining({ code: 'plugin_generation_stale' }));
        await expect(service.read('shared')).rejects.toMatchObject({ code: 'plugin_generation_stale' });

        current = true;
        await expect(service.read('shared')).resolves.toMatchObject({ digest: digest(value.bytes) });
        owner.retirePlugin('acme.alpha');
        expect(() => service.describe('shared')).toThrowError(expect.objectContaining({ code: 'plugin_generation_stale' }));
    });

    it('rechecks the selected plugin occurrence before serving bytes', async () => {
        const value = await fixture('acme.alpha');
        let committedGenerationCurrent = true;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.alpha', {
                pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: value.rootPath, files: [value.file],
            }]]),
            isPluginCurrent: async (pluginId) => pluginId === 'acme.alpha' && committedGenerationCurrent,
        });
        const service = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });

        await expect(service.read('shared')).resolves.toMatchObject({ digest: digest(value.bytes) });
        committedGenerationCurrent = false;
        await expect(service.read('shared')).rejects.toMatchObject({ code: 'plugin_generation_stale' });
    });

    it('rejects a occurrenceId record keyed under a different plugin identity', async () => {
        const value = await fixture('acme.alpha');

        await expect(createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.alpha', {
                pluginId: 'acme.beta',
                immutableGenerationId: 'beta-7',
                rootPath: value.rootPath,
                files: [value.file],
            }]]),
        })).rejects.toMatchObject({ code: 'plugin_resource_generation_invalid' });
    });

    it('rejects hostile read options without invoking or leaking accessors', async () => {
        const value = await fixture('acme.alpha');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.alpha', {
                pluginId: 'acme.alpha',
                immutableGenerationId: 'alpha-7',
                rootPath: value.rootPath,
                files: [value.file],
            }]]),
        });
        const service = owner.bind({
            pluginId: 'acme.alpha',
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        });
        const hostile = Object.create(null) as { maxBytes?: number };
        Object.defineProperty(hostile, 'maxBytes', {
            enumerable: true,
            get: () => { throw new Error('SECRET OPTION GETTER TEXT'); },
        });

        await expect(service.read('shared', hostile)).rejects.toMatchObject({
            code: 'plugin_resource_options_invalid',
            message: expect.not.stringContaining('SECRET'),
        });
    });

    it('reports packaged watch as typed unavailable and rejects hostile declarations without leaking getter text', async () => {
        const value = await fixture('acme.alpha');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([value.contribution]),
            generations: new Map([['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: value.rootPath, files: [value.file] }]]),
        });
        const service = owner.bind({ pluginId: 'acme.alpha', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        await expect(service.watch('shared', () => {})).rejects.toThrowError(expect.objectContaining({ code: 'plugin_resource_watch_unavailable' }));

        const hostile = Object.create(null) as ResolvedResourceContribution;
        Object.defineProperty(hostile, 'pluginId', { enumerable: true, get: () => { throw new Error('SECRET GETTER TEXT'); } });
        await expect(createStablePluginResourcesOwner({
            registry: registry([hostile]),
            generations: new Map(),
        })).rejects.toMatchObject({ code: 'plugin_resource_declaration_invalid', message: expect.not.stringContaining('SECRET') });

        const inherited = Object.assign(Object.create({ inherited: true }), value.contribution) as ResolvedResourceContribution;
        await expect(createStablePluginResourcesOwner({
            registry: registry([inherited]),
            generations: new Map([['acme.alpha', { pluginId: 'acme.alpha', immutableGenerationId: 'alpha-7', rootPath: value.rootPath, files: [value.file] }]]),
        })).rejects.toMatchObject({ code: 'plugin_resource_declaration_invalid' });
    });
});

describe('dynamic plugin resources (EU-4b §3.6.1)', () => {
    function dynamicContribution(pluginId: string, localId: string): ResolvedResourceContribution & Readonly<{
        sourceSpec: NonNullable<ResolvedResourceContribution['sourceSpec']>;
    }> {
        return {
            provenance: 'external',
            source: { kind: 'archive' },
            pluginId,
            pluginRootPath: '/tmp/does-not-matter',
            manifestPath: '/tmp/does-not-matter/.happier-plugin/plugin.json',
            daemonEntryPath: null,
            sourceSpec: {
                kind: 'archive', locator: `${pluginId}.tgz`, trustPolicy: 'prompt', installPolicy: 'copy',
            },
            definition: {
                kindVersion: 1,
                id: localId,
                type: 'config',
                source: 'dynamic',
                contentType: 'application/json',
            },
        };
    }

    it('preserves canonical occurrence ids and metadata without shorter host-local string ceilings', async () => {
        const contribution = dynamicContribution('acme.long-metadata', 'live');
        const contentType = `application/x-${'a'.repeat(600)}`;
        const occurrenceId = 'g'.repeat(512);
        const rootPath = `/${'long-segment/'.repeat(400)}`;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([{ ...contribution, pluginRootPath: rootPath,
                manifestPath: `${rootPath}.happier-plugin/plugin.json`,
                sourceSpec: { ...contribution.sourceSpec, locator: 'l'.repeat(5_000) },
                definition: { ...contribution.definition, contentType },
            }]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.long-metadata', occurrenceId]]),
            dynamicProducers: [{ pluginId: 'acme.long-metadata', localId: 'live', runtime: {
                read: () => 'visible bytes', observe: () => ({ dispose() {} }),
            } }],
        });
        const service = owner.bind({ pluginId: 'acme.long-metadata', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        expect(service.describe('live')).toMatchObject({ contentType });
        expect(new TextDecoder().decode((await service.read('live')).bytes)).toBe('visible bytes');
    });

    it('uses the admitted global dynamic producer in retained runner services on demand', async () => {
        const pluginId = 'acme.retained-resource';
        const localId = 'live';
        const contribution = dynamicContribution(pluginId, localId);
        let reads = 0;
        const liveOwner = await createStablePluginResourcesOwner({
            registry: registry([contribution]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([[pluginId, 'admitted-occurrence']]),
            dynamicProducers: [{ pluginId, localId, runtime: {
                read: () => JSON.stringify({ revision: ++reads }),
                observe: () => ({ dispose() {} }),
            } }],
        });
        const retained = await createRetainedRunnerPluginResources({
            pluginId, rootPath: contribution.pluginRootPath!,
            sourceIdentity: 'retained-source',
            declarations: [{ id: localId, source: 'dynamic', kind: 'config', scope: 'global',
                contentType: 'application/json' }],
            liveOwner,
        });
        if (!retained) throw new Error('Expected Resource service for the admitted dynamic declaration');
        const controller = new AbortController();
        try {
            const service = retained.owner.bind({
                pluginId, signal: controller.signal, isOccurrenceCurrent: () => true,
            });
            expect((await retained.describe(service))[localId]).toMatchObject({ id: localId, contentType: 'application/json' });
            expect(reads).toBe(1);
            expect(new TextDecoder().decode((await service.read(localId)).bytes)).toBe('{"revision":2}');
            liveOwner.retirePlugin(pluginId);
            await expect(service.read(localId)).rejects.toMatchObject({ code: 'plugin_generation_stale' });
        } finally {
            controller.abort();
        }
    });

    it('admits independent global producers without an unrelated four-read throttle', async () => {
        const localIds = Array.from({ length: 6 }, (_, index) => `resource-${index}`);
        const reads = new Map<string, number>();
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        const creating = createStablePluginResourcesOwner({
            registry: registry(localIds.map((localId) => dynamicContribution('acme.admission', localId))),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.admission', 'admission-1']]),
            dynamicProducers: localIds.map((localId) => ({ pluginId: 'acme.admission', localId, runtime: {
                async read() {
                    reads.set(localId, (reads.get(localId) ?? 0) + 1);
                    await pending;
                    return localId;
                },
                observe: () => ({ dispose() {} }),
            } })),
        });
        try {
            await vi.waitFor(() => expect(reads.size).toBe(localIds.length));
        } finally {
            release();
            await creating;
        }
        const owner = await creating;
        expect([...reads.values()]).toEqual(localIds.map(() => 1));
        const service = owner.bind({ pluginId: 'acme.admission', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        expect(new TextDecoder().decode((await service.read('resource-5')).bytes)).toBe('resource-5');
        expect(reads.get('resource-5')).toBe(2);
        expect(reads.get('resource-0')).toBe(1);
    });

    it('leaves an in-flight Resource read in charge when its same-plugin Action prepares services', async () => {
        let reads = 0;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.prepare-read', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.prepare-read', 'prepare-read-1']]),
            dynamicProducers: [{ pluginId: 'acme.prepare-read', localId: 'live',
                prepareRuntime: async () => undefined,
                runtime: {
                    async read() {
                        reads += 1;
                        await owner.preparePlugin('acme.prepare-read');
                        return 'prepared';
                    },
                    observe() { return { dispose() {} }; },
                },
            }],
        });
        const service = owner.bind({ pluginId: 'acme.prepare-read', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        expect(() => service.describe('live')).toThrowError(expect.objectContaining({ code: 'plugin_resource_context_unavailable' }));
        expect(Buffer.from((await service.read('live')).bytes).toString()).toBe('prepared');
        expect(reads).toBe(1);
        await service.read('live');
        expect(reads).toBe(2);
    });

    it('shares own Resource snapshots while demanded and preserves explicit fresh reads', async () => {
        let relation = 'one';
        let reads = 0;
        let invalidate: (() => void) | undefined;
        const owner = await createStablePluginResourcesOwner({
            registry: registry(['links', 'composed'].map((id) => dynamicContribution('acme.compose', id))),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.compose', 'compose-1']]),
            dynamicProducers: [{
                pluginId: 'acme.compose', localId: 'links',
                runtime: {
                    read() { reads += 1; return relation; },
                    observe(notify) { invalidate = notify; return { dispose() { invalidate = undefined; } }; },
                },
            }, {
                pluginId: 'acme.compose', localId: 'composed',
                runtime: {
                    async read({ resources }) { return (await resources.read('links')).bytes; },
                    observe(notify, { resources }) { return resources.watch('links', notify); },
                },
            }],
        });
        const controller = new AbortController();
        const service = owner.bind({ pluginId: 'acme.compose', signal: controller.signal, isOccurrenceCurrent: () => true });
        const linksWatch = await service.watch('links', () => undefined);
        await service.read('links');
        const before = reads;
        const composedWatch = await service.watch('composed', () => undefined);
        await expect(service.read('composed')).resolves.toMatchObject({ bytes: new Uint8Array(Buffer.from('one')) });
        expect(reads).toBe(before);
        relation = 'two';
        // An explicit host read refreshes even though a demanded snapshot exists.
        await expect(service.read('links')).resolves.toMatchObject({ bytes: new Uint8Array(Buffer.from('two')) });
        expect(reads).toBe(before + 1);
        relation = 'three';
        invalidate!();
        await expect.poll(async () => Buffer.from((await service.read('composed')).bytes).toString()).toBe('three');
        composedWatch.dispose();
        linksWatch.dispose();
        relation = 'four';
        const afterDisposal = reads;
        await expect(service.read('composed')).resolves.toMatchObject({ bytes: new Uint8Array(Buffer.from('four')) });
        expect(reads).toBe(afterDisposal + 1);
        controller.abort();
    });

    it('coalesces concurrent reads without sharing mutable returned bytes or caller cancellation', async () => {
        let finish: ((value: string) => void) | undefined;
        let reads = 0;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.concurrent', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.concurrent', 'concurrent-1']]),
            dynamicProducers: [{ pluginId: 'acme.concurrent', localId: 'live', runtime: {
                read() { reads += 1; return finish === undefined ? 'admitted' : new Promise<string>((resolve) => { finish = resolve; }); },
                observe() { return { dispose() {} }; },
            } }],
        });
        finish = () => undefined;
        const service = owner.bind({ pluginId: 'acme.concurrent', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        const cancellation = new AbortController();
        const cancelled = service.read('live', { signal: cancellation.signal });
        const rejected = expect(cancelled).rejects.toMatchObject({ code: 'plugin_resource_aborted' });
        const second = service.read('live');
        const third = service.read('live');
        await expect.poll(() => reads).toBe(2);
        cancellation.abort();
        finish!('shared');
        await rejected;
        const [a, b] = await Promise.all([second, third]);
        a.bytes[0] = 0;
        expect(Buffer.from(b.bytes).toString()).toBe('shared');
        expect(reads).toBe(2);
    });

    it('rejects direct and indirect own Resource read cycles', async () => {
        const owner = await createStablePluginResourcesOwner({
            registry: registry(['direct', 'a', 'b'].map((id) => dynamicContribution('acme.cycles', id))),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.cycles', 'cycles-1']]),
            dynamicProducers: ['direct', 'a', 'b'].map((id) => ({
                pluginId: 'acme.cycles', localId: id,
                runtime: {
                    async read({ resources }: PluginDynamicResourceInvocationOptionsV1) { return (await resources.read(id === 'direct' ? 'direct' : id === 'a' ? 'b' : 'a')).bytes; },
                    observe() { return { dispose() {} }; },
                },
            })),
        });
        const service = owner.bind({ pluginId: 'acme.cycles', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        await expect(service.read('direct')).rejects.toMatchObject({ code: 'plugin_resource_dependency_cycle' });
        await expect(service.read('a')).rejects.toMatchObject({ code: 'plugin_resource_dependency_cycle' });
    });

    it('rejects recursive Resource observations without retaining circular demand', async () => {
        const aborted: AbortSignal[] = [];
        const owner = await createStablePluginResourcesOwner({
            registry: registry(['a', 'b'].map((id) => dynamicContribution('acme.observer-cycle', id))),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.observer-cycle', 'observer-cycle-1']]),
            dynamicProducers: ['a', 'b'].map((id) => ({ pluginId: 'acme.observer-cycle', localId: id, runtime: {
                read() { return id; },
                observe(notify: () => void, { resources, signal }: PluginDynamicResourceInvocationOptionsV1) {
                    aborted.push(signal);
                    return resources.watch(id === 'a' ? 'b' : 'a', notify);
                },
            } })),
        });
        const service = owner.bind({ pluginId: 'acme.observer-cycle', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        await expect(service.watch('a', () => undefined)).rejects.toThrow(expect.objectContaining({ code: 'plugin_resource_dependency_cycle' }));
        expect(aborted).toHaveLength(2);
        expect(aborted.every((signal) => signal.aborted)).toBe(true);
    });

    it('admits more than the former declaration count within one plugin occurrence', async () => {
        const pluginCount = 513;
        const contributions = Array.from({ length: pluginCount }, (_, index) => (
            dynamicContribution('acme.many', `resource-${index}`)
        ));
        const dynamicProducers = Array.from({ length: pluginCount }, (_, index) => ({
            pluginId: 'acme.many',
            localId: `resource-${index}`,
            runtime: {
                read: () => new Uint8Array(),
                observe: () => ({ dispose: () => undefined }),
            },
        }));
        const dynamicOccurrenceIdsByPluginId = new Map(
            [['acme.many', 'occurrenceId-many']],
        );

        const owner = await createStablePluginResourcesOwner({
            registry: registry(contributions),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId,
            dynamicProducers,
        });

        const service = owner.bind({ pluginId: 'acme.many', signal: new AbortController().signal, isOccurrenceCurrent: () => true });
        expect(service.describe(`resource-${pluginCount - 1}`).size).toBe(0);
    });

    it('derives only readable/dynamic capability facts from the admitted registry', async () => {
        const packaged = await fixture('acme.alpha', 'packaged');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([
                packaged.contribution,
                dynamicContribution('acme.alpha', 'live'),
            ]),
            generations: new Map([['acme.alpha', {
                pluginId: 'acme.alpha',
                immutableGenerationId: 'alpha-9',
                rootPath: packaged.rootPath,
                files: [packaged.file],
            }]]),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-9']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: () => new Uint8Array(Buffer.from('{"live":true}')),
                    observe: () => ({ dispose: () => {} }),
                },
            }],
        });
        const capability = owner.getPluginUiResourceCapability('acme.alpha');

        expect(capability).toEqual({ readable: true, dynamic: true });
        expect(Object.keys(capability).sort()).toEqual(['dynamic', 'readable']);
        expect(owner.getPluginUiResourceCapability('acme.other')).toEqual({
            readable: false,
            dynamic: false,
        });
        owner.retirePlugin('acme.alpha');
        expect(owner.getPluginUiResourceCapability('acme.alpha')).toEqual({
            readable: false,
            dynamic: false,
        });
    });

    it('keeps a packaged-only selected plugin readable without advertising a watch', async () => {
        const packaged = await fixture('acme.packaged-only', 'guide');
        const owner = await createStablePluginResourcesOwner({
            registry: registry([packaged.contribution]),
            generations: new Map([['acme.packaged-only', {
                pluginId: 'acme.packaged-only',
                immutableGenerationId: 'packaged-only-1',
                rootPath: packaged.rootPath,
                files: [packaged.file],
            }]]),
        });

        // This is a mount-level fact only. The owner intentionally does not
        // disclose its exact local-id inventory here; it continues to resolve
        // and admit each call against that private canonical inventory.
        expect(owner.getPluginUiResourceCapability('acme.packaged-only')).toEqual({
            readable: true,
            dynamic: false,
        });
    });

    it('reads a dynamic resource from its registered producer and invalidates on a real change', async () => {
        let current = Buffer.from('{"count":1}');
        let invalidate: (() => void) | null = null;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-dynamic-9']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: () => new Uint8Array(current),
                    observe: (notify: () => void) => {
                        invalidate = notify;
                        return { dispose: () => { invalidate = null; } };
                    },
                },
            }],
        });
        const service = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });

        const first = await service.read('live');
        expect(Buffer.from(first.bytes).toString('utf8')).toBe('{"count":1}');
        expect(first.digest).toBe(digest(Buffer.from('{"count":1}')));

        const changes: { digest: string }[] = [];
        const subscription = await service.watch('live', (change) => { changes.push(change); });
        expect(invalidate).toBeTypeOf('function');

        current = Buffer.from('{"count":2}');
        invalidate!();
        await new Promise((resolve) => setTimeout(resolve, 5));

        expect(changes).toEqual([{ digest: digest(Buffer.from('{"count":2}')) }]);
        const second = await service.read('live');
        expect(Buffer.from(second.bytes).toString('utf8')).toBe('{"count":2}');

        subscription.dispose();
        expect(invalidate).toBeNull();
    });

    it('accepts cross-realm Uint8Array dynamic resource bytes and rejects other views', async () => {
        const realmBytes = new Script('new Uint8Array([7, 8, 9])').runInContext(createContext({})) as Uint8Array;
        let produced: unknown = realmBytes;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-dynamic-9']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    // Deliberately cross the plugin boundary with an invalid view below.
                    read: () => produced as Uint8Array,
                    observe: () => ({ dispose: () => {} }),
                },
            }],
        });
        const service = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });

        await expect(service.read('live')).resolves.toMatchObject({ bytes: new Uint8Array([7, 8, 9]) });

        produced = new Int8Array([7, 8, 9]);
        await expect(service.read('live')).rejects.toMatchObject({ code: 'plugin_resource_producer_invalid' });
    });

    it('suppresses an invalidation whose bytes did not actually change', async () => {
        // Discriminating control against "just forward every producer notify":
        // that implementation would flood the observer with re-reads of bytes
        // it already has.
        const bytes = Buffer.from('stable');
        let invalidate: (() => void) | null = null;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-dynamic-9']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: () => new Uint8Array(bytes),
                    observe: (notify: () => void) => {
                        invalidate = notify;
                        return { dispose: () => { invalidate = null; } };
                    },
                },
            }],
        });
        const service = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        const changes: { digest: string }[] = [];
        await service.watch('live', (change) => { changes.push(change); });
        invalidate!();
        invalidate!();
        invalidate!();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(changes).toEqual([]);
    });

    it('marks the LKG stale once, then converges after one transient settlement failure without a second signal', async () => {
        // A dynamic producer is level-triggered, but one accepted wakeup still
        // has to converge. The first failed settlement must first wake the
        // generic digest-only consumer with A so it becomes stale, then the
        // owner-local retry can recover to B without another producer signal.
        let current = Buffer.from('A');
        let failNextSettlementRead = false;
        let invalidate: (() => void) | null = null;
        const owner = await createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-dynamic-9']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: () => {
                        if (failNextSettlementRead) {
                            failNextSettlementRead = false;
                            throw new Error('transient producer read failure');
                        }
                        return new Uint8Array(current);
                    },
                    observe: (notify: () => void) => {
                        invalidate = notify;
                        return { dispose: () => { invalidate = null; } };
                    },
                },
            }],
        });
        const service = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        });
        const changes: { digest: string }[] = [];
        await service.watch('live', (change) => { changes.push(change); });
        // Let establishment resynchronization settle before arming the failure
        // intended only for the producer invalidation below.
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(changes).toEqual([]);

        current = Buffer.from('B');
        failNextSettlementRead = true;
        invalidate!();

        // No second producer notification follows. A green implementation has
        // to perform its owner-local bounded resettlement rather than rely on a
        // UI poller, reconnect, or another broker signal.
        await new Promise((resolve) => setTimeout(resolve, 450));

        expect(changes).toEqual([
            { digest: digest(Buffer.from('A')) },
            { digest: digest(Buffer.from('B')) },
        ]);
    });

    it('refuses a dynamic declaration with no registered producer', async () => {
        await expect(createStablePluginResourcesOwner({
            registry: registry([dynamicContribution('acme.alpha', 'live')]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-dynamic-9']]),
            dynamicProducers: [],
        })).rejects.toMatchObject({ code: 'plugin_resource_producer_unavailable' });
    });
});

describe('dynamic resource watch retirement (EU-4b)', () => {
    it('stops delivering to a watcher whose plugin occurrenceId is no longer current', async () => {
        let current = Buffer.from('a');
        let invalidate: (() => void) | null = null;
        let disposedProducerSubscriptions = 0;
        let generationCurrent = true;
        const contribution: ResolvedResourceContribution = {
            provenance: 'external',
            source: { kind: 'archive' },
            pluginId: 'acme.alpha',
            pluginRootPath: '/tmp/does-not-matter',
            manifestPath: '/tmp/does-not-matter/.happier-plugin/plugin.json',
            daemonEntryPath: null,
            sourceSpec: {
                kind: 'archive', locator: 'acme.alpha.tgz', trustPolicy: 'prompt', installPolicy: 'copy',
            },
            definition: {
                kindVersion: 1, id: 'live', type: 'config', source: 'dynamic', contentType: 'application/json',
            },
        };
        const owner = await createStablePluginResourcesOwner({
            registry: registry([contribution]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.alpha', 'alpha-dynamic-11']]),
            dynamicProducers: [{
                pluginId: 'acme.alpha',
                localId: 'live',
                runtime: {
                    read: () => new Uint8Array(current),
                    observe: (notify: () => void) => {
                        invalidate = notify;
                        return { dispose: () => { disposedProducerSubscriptions += 1; invalidate = null; } };
                    },
                },
            }],
        });
        const service = owner.bind({
            pluginId: 'acme.alpha', signal: new AbortController().signal,
            isOccurrenceCurrent: () => generationCurrent,
        });
        const changes: { digest: string }[] = [];
        await service.watch('live', (change) => { changes.push(change); });

        current = Buffer.from('b');
        invalidate!();
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(changes).toHaveLength(1);

        generationCurrent = false;
        current = Buffer.from('c');
        invalidate!();
        await new Promise((resolve) => setTimeout(resolve, 5));

        expect(changes).toHaveLength(1);
        expect(disposedProducerSubscriptions).toBe(1);
    });
});

describe('global dynamic resource per-call approvalContext isolation', () => {
    it('passes per-call approvalContext to bindDynamicResourceActions for queried and unqueried reads without leaking across calls', async () => {
        const seenApprovalContexts: Array<unknown> = [];
        const contribution: ResolvedResourceContribution = {
            provenance: 'external',
            source: { kind: 'archive' },
            pluginId: 'acme.brokered',
            pluginRootPath: '/tmp/does-not-matter',
            manifestPath: '/tmp/does-not-matter/.happier-plugin/plugin.json',
            daemonEntryPath: null,
            sourceSpec: {
                kind: 'archive', locator: 'acme.brokered.tgz', trustPolicy: 'prompt', installPolicy: 'copy',
            },
            definition: {
                kindVersion: 1, id: 'target-options', type: 'config', source: 'dynamic', scope: 'global', contentType: 'application/json',
            },
        };
        const owner = await createStablePluginResourcesOwner({
            registry: registry([contribution]),
            generations: new Map(),
            dynamicOccurrenceIdsByPluginId: new Map([['acme.brokered', 'brokered-occ-1']]),
            bindDynamicResourceActions: (input) => {
                seenApprovalContexts.push(input.approvalContext);
                const tag = (input.approvalContext as { surface?: string } | undefined)?.surface ?? 'none';
                return {
                    readAction: async () => ({ ok: true, result: { tag } }),
                    observeAction: async () => { throw new Error('This resource reads its Action once per read'); },
                };
            },
            dynamicProducers: [{
                pluginId: 'acme.brokered',
                localId: 'target-options',
                runtime: {
                    read: async (options) => {
                        const res = await options.readAction({ pluginId: 'acme.brokered', localId: 'options' }, {});
                        if (!res.ok || !isRecord(res.result)) throw new Error('Expected the bound Action result');
                        return new TextEncoder().encode(JSON.stringify({ tag: res.result.tag, query: options.query ?? null }));
                    },
                    observe: () => ({ dispose() {} }),
                },
            }],
        });

        seenApprovalContexts.length = 0;
        const approvalA = { surface: 'ui' } as never;
        const approvalB = { surface: 'cli' } as never;

        // 1. Queried read with approvalContext A
        const queriedA = await owner.bind({
            pluginId: 'acme.brokered',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            query: { fieldPath: 'team-1' },
            requesterContext: { approvalContext: approvalA },
        }).read('target-options');
        expect(JSON.parse(new TextDecoder().decode(queriedA.bytes))).toEqual({ tag: 'ui', query: { fieldPath: 'team-1' } });

        // 2. Subsequent queried read without approvalContext must see undefined (zero leakage)
        const queriedNone = await owner.bind({
            pluginId: 'acme.brokered',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            query: { fieldPath: 'personal-1' },
        }).read('target-options');
        expect(JSON.parse(new TextDecoder().decode(queriedNone.bytes))).toEqual({ tag: 'none', query: { fieldPath: 'personal-1' } });

        // 3. Unqueried read with approvalContext B must NOT cache into globalContext
        const unqueriedB = await owner.bind({
            pluginId: 'acme.brokered',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            requesterContext: { approvalContext: approvalB },
        }).read('target-options');
        expect(JSON.parse(new TextDecoder().decode(unqueriedB.bytes))).toEqual({ tag: 'cli', query: null });

        // 4. Subsequent unqueried read without approvalContext must NOT receive B's bytes or approvalContext
        const unqueriedNone = await owner.bind({
            pluginId: 'acme.brokered',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }).read('target-options');
        expect(JSON.parse(new TextDecoder().decode(unqueriedNone.bytes))).toEqual({ tag: 'none', query: null });

        expect(seenApprovalContexts).toEqual([approvalA, undefined, approvalB, undefined]);

        // 5. Cross-requester approvalContext mismatch must fail closed
        await expect(owner.bind({
            pluginId: 'acme.brokered',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            requesterAccountId: 'requester-A',
            requesterContext: {
                approvalContext: {
                    externalActionExecutionAuthorization: { binding: { accountId: 'requester-B' } },
                } as never,
            },
        }).read('target-options')).rejects.toMatchObject({ code: 'plugin_resource_demand_unavailable' });
    });
});

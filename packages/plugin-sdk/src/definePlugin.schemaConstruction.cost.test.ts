import { expect, it, vi } from 'vitest';

import * as strictJson from '../../protocol/src/plugins/contributions/strictJsonValue.js';
import { defineProtocolObject, defineProtocolString } from '../../protocol/src/plugins/actions/protocolComposableSchema.js';
import { definePlugin } from './definePlugin.js';
import { defineContributionPoint, defineContributionProtocol } from './targetedContributionAuthoring.js';
import { parsePluginManifest } from './manifest.js';
import { createPluginRegistrationScope } from './registration/scope.js';

it('captures author input without building unused Action descriptors or copying owned parsers', () => {
    const clones = vi.spyOn(strictJson, 'cloneStrictPluginJsonValue');
    try {
        const inputSchema = defineProtocolObject({ name: defineProtocolString() }, { policy: 'closed' });
        const action = { title: 'Read', surfaces: ['plugin'] as const, inputSchema, run: () => undefined };
        const plugin = definePlugin({ id: 'test.cold-schema', version: '1.0.0', actions: { read: action } });
        action.title = 'Changed after capture';
        const documents = () => clones.mock.calls.filter(([, path]) => path === 'schema').length;
        console.info('cold-plugin-schema-documents', documents());
        expect(plugin.actionContracts.read.localId).toBe('read');
        expect(documents()).toBe(0);
        expect(plugin.manifest.id).toBe('test.cold-schema');
        const contributes = plugin.manifest.contributes;
        expect(contributes.actions?.[0]?.title).toBe('Read');
        expect(contributes.actions?.[0]?.inputSchema).toBe(inputSchema.jsonSchema);
        expect(plugin.manifest.contributes).toBe(contributes);
        const afterFirstRead = documents();
        expect(afterFirstRead).toBeGreaterThan(0);
        expect(JSON.parse(JSON.stringify(plugin.manifest)).contributes.actions[0].inputSchema)
            .toEqual(inputSchema.jsonSchema);
        expect(documents()).toBe(afterFirstRead);
    } finally {
        clones.mockRestore();
    }
});

it('retains contribution point identities without projecting their unused schema documents', () => {
    const clones = vi.spyOn(strictJson, 'cloneStrictPluginJsonValue');
    try {
        const schema = defineProtocolObject({ name: defineProtocolString() }, { policy: 'closed' });
        const action: { surfaces: readonly ['plugin']; dangerLevel: 'safe' | 'writesRemote' } = {
            surfaces: ['plugin'], dangerLevel: 'safe',
        };
        const operations = { read: { required: true, input: { kind: 'protocolDefined', schema },
            resultSchema: schema, action } } as const;
        const one = defineContributionProtocol({ id: 'cold-point', version: 1, operations });
        const two = defineContributionProtocol({ id: 'cold-point', version: 2, operations });
        action.dangerLevel = 'writesRemote';
        const plugin = definePlugin({ id: 'test.cold-point-owner', version: '1.0.0', contributionPoints: {
            single: one.point(), combined: defineContributionPoint([one, two]),
        } });
        expect(plugin.contributionPoints.single.protocol).toEqual({ id: 'cold-point', version: 1 });
        expect(clones.mock.calls.filter(([, path]) => path === 'schema')).toHaveLength(0);
        const parsed = parsePluginManifest(structuredClone(plugin.manifest));
        if (!parsed.ok) throw new Error(JSON.stringify(parsed.diagnostics));
        expect(parsed.manifest.contributes.pluginContributionPoints).toHaveLength(2);
        expect(one.operations.read.declaration.dangerLevel).toBe('safe');
        const afterRead = clones.mock.calls.length;
        expect(plugin.manifest).toBe(plugin.manifest);
        expect(clones.mock.calls).toHaveLength(afterRead);
    } finally {
        clones.mockRestore();
    }
});

it('short-circuits primitive author fields before checking schema ownership during definePlugin capture', async () => {
    const schemaMod = await import('../../protocol/src/plugins/actions/protocolComposableSchema.js');
    const ownedSpy = vi.spyOn(schemaMod, 'isOwnedProtocolComposableSchema');
    try {
        const plugin = definePlugin({
            id: 'test.primitive-short-circuit',
            version: '1.0.0',
            actions: {
                ping: {
                    title: 'Ping',
                    description: 'Ping action',
                    surfaces: ['plugin'] as const,
                    dangerLevel: 'safe',
                    readOnly: true,
                    run: () => ({ ok: true }),
                },
            },
        });
        const primitiveChecks = ownedSpy.mock.calls.filter(([arg]) => arg === null || typeof arg !== 'object');
        expect(primitiveChecks).toHaveLength(0);
        expect(plugin.actionContracts.ping.localId).toBe('ping');
    } finally {
        ownedSpy.mockRestore();
    }
});


it('loads and activates a storage runtime before projecting an unrelated Action schema', async () => {
    const runtime = await import('./test-support/definePluginStorageRuntime.js');
    expect(runtime.schemaReads).toBe(0);
    const scope = createPluginRegistrationScope({
        pluginId: 'test.cold-storage',
        target: { realm: 'daemon' },
        rights: [{ family: 'actions', localId: 'read', target: { realm: 'daemon' } }],
    });
    await runtime.activate(scope.api);
    expect(runtime.schemaReads).toBe(0);

    const { contributes } = runtime.plugin.manifest;
    expect(contributes.actions?.[0]?.inputSchema).toMatchObject({
        type: 'object',
        properties: { name: { type: 'string' } },
    });
    expect(contributes.daemonDatabases).toEqual([{ id: 'index', migrations: [{ id: 'index-v1', version: 1 }], incumbentQueryFixtureId: 'read-index' }]);
    expect(contributes.accountCollections).toMatchObject([{
        id: 'records',
        migrations: [{ id: 'records-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }],
    }]);
    expect(runtime.daemonDatabases).toEqual({
        index: { migrations: [{ id: 'index-v1', version: 1, up: runtime.migrateDatabase }], incumbentQueryFixture: runtime.incumbentQueryFixture },
    });
    expect(runtime.collectionMigrations).toEqual({
        records: [{ id: 'records-v2', fromSchemaVersion: 1, toSchemaVersion: 2, migrate: runtime.migrateRecord }],
    });
    expect(runtime.schemaReads).toBe(1);
});

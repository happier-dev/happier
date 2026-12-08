import type { AccessProviderCatalogEntry } from './catalog.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    accessProviderRoleInputProjection,
    defineAccessProviderSchemas,
} from '@happier-dev/protocol/plugins/contributions/accessProviders';
import {
    defineProtocolObject,
    pluginJsonValuesEqual,
} from '@happier-dev/protocol/plugins/actions/protocolComposableSchema';

describe('relayAccess catalog & tailscale membership cold-import and AJV compile cost contract', () => {
    afterEach(() => {
        vi.doUnmock('@happier-dev/protocol/plugins/contributions/catalog');
        vi.doUnmock('@happier-dev/protocol/plugins/contributions/accessProviders');
        vi.doUnmock('@happier-dev/protocol/plugins/actions/json-schema-validation');
        vi.resetModules();
    });

    it('imports catalog and tailscale membership without loading heavy protocol contribution barrels', async () => {
        let heavyCatalogLoads = 0;
        let heavyAccessProvidersLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/contributions/catalog', () => {
            heavyCatalogLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/plugins/contributions/catalog');
        });
        vi.doMock('@happier-dev/protocol/plugins/contributions/accessProviders', () => {
            heavyAccessProvidersLoads += 1;
            throw new Error('Unexpected eager import of @happier-dev/protocol/plugins/contributions/accessProviders');
        });

        const [catalog, membership] = await Promise.all([
            import('./catalog.js'),
            import('./providers/tailscale/membership.js'),
        ]);

        expect(heavyCatalogLoads).toBe(0);
        expect(heavyAccessProvidersLoads).toBe(0);
        expect(catalog.relayAccessProviderIds).toEqual([
            'localOnly',
            'lan',
            'tailscaleServe',
            'tailscaleFunnel',
            'cloudflareQuick',
            'cloudflareNamed',
            'tailscale',
            'caddy',
        ]);
        expect(catalog.filterRelayAccessProviderDescriptors({ allowTailscale: false, allowCloudflareTunnel: false }).map(d => d.id))
            .toEqual(['localOnly', 'lan', 'cloudflareQuick', 'tailscale', 'caddy']);
        expect(membership.tailscaleMembershipPrograms.join.id).toBe('tailscale-join');
        expect(membership.tailscaleMembershipPrograms.leave.id).toBe('tailscale-leave');
    });

    it('preserves exact canonical join/leave inputSchema parity and identity stability', async () => {
        vi.resetModules();
        const [{ relayAccessProviderDescriptorsById }, { tailscaleMembershipPrograms }] = await Promise.all([
            import('./catalog.js'),
            import('./providers/tailscale/membership.js'),
        ]);

        const expected = defineAccessProviderSchemas({
            config: defineProtocolObject({}, { policy: 'closed' }),
        });

        expect(tailscaleMembershipPrograms.join.inputSchema).toEqual(expected.joinInput.jsonSchema);
        expect(tailscaleMembershipPrograms.leave.inputSchema).toEqual(expected.leaveInput.jsonSchema);
        expect(tailscaleMembershipPrograms.join.inputSchema).toBe(tailscaleMembershipPrograms.join.inputSchema);
        expect(tailscaleMembershipPrograms.leave.inputSchema).toBe(tailscaleMembershipPrograms.leave.inputSchema);

        const tailscaleDescriptor = relayAccessProviderDescriptorsById.tailscale!;
        expect(pluginJsonValuesEqual(
            tailscaleMembershipPrograms.join.inputSchema,
            accessProviderRoleInputProjection(tailscaleDescriptor.definition, 'join'),
        )).toBe(true);
        expect(pluginJsonValuesEqual(
            tailscaleMembershipPrograms.leave.inputSchema,
            accessProviderRoleInputProjection(tailscaleDescriptor.definition, 'leave'),
        )).toBe(true);

        // Own enumerable property semantics preserved for serialization and object spreads.
        expect(Object.keys(tailscaleMembershipPrograms.join)).toContain('inputSchema');
        expect(Object.keys(tailscaleMembershipPrograms.leave)).toContain('inputSchema');
        expect(JSON.parse(JSON.stringify(tailscaleMembershipPrograms.join)).inputSchema).toEqual(expected.joinInput.jsonSchema);
    });

    it('compiles each configSchema at most once across repeated parseRelayAccessConfig calls', async () => {
        const realValidation = await vi.importActual<typeof import('@happier-dev/protocol/plugins/actions/json-schema-validation')>(
            '@happier-dev/protocol/plugins/actions/json-schema-validation',
        );
        let compileCalls = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/actions/json-schema-validation', () => ({
            ...realValidation,
            compilePluginJsonSchema: (schema: object) => {
                compileCalls += 1;
                return realValidation.compilePluginJsonSchema(schema);
            },
        }));

        const {
            createBuiltinRelayAccessSelection,
            parseRelayAccessConfig,
            relayAccessProviderDescriptorsById,
        } = await import('./catalog.js');

        const cloudflareValid = {
            provider: { kind: 'builtin', id: 'cloudflareNamed' },
            config: {
                hostname: 'app.example.test',
                controller: {
                    accountId: 'acc-1',
                    zoneId: 'zone-1',
                    connector: { imageRef: 'cloudflare/cloudflared:2025.1', version: '2025.1' },
                    tunnel: { kind: 'create', name: 'happier-home' },
                    owned: [{ hostname: 'app.example.test', path: '/', expectedService: 'http://127.0.0.1:3005' }],
                    dnsOwnership: [{ hostname: 'app.example.test', recordId: 'rec-1' }],
                },
            },
            credentialRefs: [],
        };
        const cloudflareInvalid = {
            provider: { kind: 'builtin', id: 'cloudflareNamed' },
            config: { hostname: '' },
            credentialRefs: [],
        };
        const localValid = { provider: { kind: 'builtin', id: 'localOnly' }, config: {}, credentialRefs: [] };
        const tailscaleValid = { provider: { kind: 'builtin', id: 'tailscaleServe' }, config: {}, credentialRefs: [] };
        const lanValid = { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://lan.example.test' }, credentialRefs: [] };
        const lanInvalid = { provider: { kind: 'builtin', id: 'lan' }, config: { url: 'https://lan.example.test', extra: true }, credentialRefs: [] };

        for (let i = 0; i < 100; i += 1) {
            expect(parseRelayAccessConfig(cloudflareValid)).not.toBeNull();
            expect(parseRelayAccessConfig(cloudflareInvalid)).toBeNull();
            expect(parseRelayAccessConfig(localValid)).not.toBeNull();
            expect(parseRelayAccessConfig(tailscaleValid)).not.toBeNull();
            expect(parseRelayAccessConfig(lanValid)).not.toBeNull();
            expect(parseRelayAccessConfig(lanInvalid)).toBeNull();
        }

        // localOnly and tailscaleServe share `emptyConfig` (1 schema), lan (1), cloudflareNamed (1) = 3 compiles total across 600 calls.
        expect(compileCalls).toBe(3);

        // Custom plugin catalog entry compiles once and validates repeated calls.
        const customCatalog: readonly AccessProviderCatalogEntry[] = [{
            provider: { pluginId: 'example.access', localId: 'custom' },
            definition: {
                ...relayAccessProviderDescriptorsById.localOnly!.definition,
                id: 'custom',
                configSchema: {
                    type: 'object',
                    properties: { endpoint: { type: 'string', minLength: 1 } },
                    required: ['endpoint'],
                    additionalProperties: false,
                },
                credentialPurposes: [{ purpose: 'tunnel.manage', required: false }],
            },
        }];

        for (let i = 0; i < 25; i += 1) {
            expect(parseRelayAccessConfig({
                provider: { pluginId: 'example.access', localId: 'custom' },
                config: { endpoint: 'https://edge.example.test' },
                credentialRefs: [],
            }, customCatalog)).not.toBeNull();
            expect(parseRelayAccessConfig({
                provider: { pluginId: 'example.access', localId: 'custom' },
                config: {},
                credentialRefs: [],
            }, customCatalog)).toBeNull();
        }
        expect(compileCalls).toBe(4);

        // Credential purpose admission and createBuiltinRelayAccessSelection refusal remain intact.
        expect(parseRelayAccessConfig({
            provider: { kind: 'builtin', id: 'localOnly' },
            config: {},
            credentialRefs: [{
                purpose: 'undeclared.purpose',
                credentialRef: {
                    kind: 'connectedAccount',
                    account: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'acct-1' },
                },
            }],
        })).toBeNull();
        expect(() => createBuiltinRelayAccessSelection('lan', {})).toThrow(/invalid_access_provider_selection/);
    });

    it('reads local relay access config without loading heavy accessProviders barrel when no route is present', async () => {
        const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
        const { join } = await import('node:path');
        const { tmpdir } = await import('node:os');
        let heavyAccessProvidersLoads = 0;

        vi.resetModules();
        vi.doMock('@happier-dev/protocol/plugins/contributions/accessProviders', () => {
            heavyAccessProvidersLoads += 1;
            throw new Error('Unexpected import of @happier-dev/protocol/plugins/contributions/accessProviders');
        });

        const { readLocalRelayAccessConfig } = await import('./localConfig.js');
        const homeDir = await mkdtemp(join(tmpdir(), 'w43a-local-cfg-'));
        try {
            await mkdir(join(homeDir, 'relay', 'access'), { recursive: true });
            await writeFile(
                join(homeDir, 'relay', 'access', 'local.json'),
                JSON.stringify({ provider: { kind: 'builtin', id: 'localOnly' }, config: {}, credentialRefs: [] }),
                'utf8',
            );
            const record = await readLocalRelayAccessConfig(homeDir);
            expect(record).toEqual({
                selection: { provider: { kind: 'builtin', id: 'localOnly' }, config: {}, credentialRefs: [] },
            });
            expect(heavyAccessProvidersLoads).toBe(0);
        } finally {
            await rm(homeDir, { recursive: true, force: true });
        }
    });
});

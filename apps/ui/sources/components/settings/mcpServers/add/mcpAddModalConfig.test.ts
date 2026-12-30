import { describe, expect, it } from 'vitest';

import { BUILT_IN_REGISTRY_SOURCES_V1, createRegistryHostV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, McpRegistryServerV1Schema } from '@happier-dev/protocol/registries';
import { mapMcpRegistryServerV1 } from '@happier-dev/protocol/mcp/servers/registry/mapMcpRegistryServerV1';
import { createMcpServerActionExecuteV1, MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import { commitMcpServerCatalogMutationV1, loadMcpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import type { McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import type { McpServerCatalogEntryV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';

import {
  buildMcpAddDetailModel,
  findAddedMcpServer,
  mcpAddCreateInputs,
  missingMcpAddFields,
  seedMcpAddValues,
} from './mcpAddModalConfig';

const input = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  target: 'env',
  required: false,
  secret: false,
  ...extra,
});
const server = (overrides: Record<string, unknown>) =>
  McpRegistryServerV1Schema.parse({
    name: 'io.github.example/server',
    description: 'An example server.',
    version: '1.2.0',
    status: 'active',
    remotes: [],
    packages: [],
    ...overrides,
  });
const npmPackage = (environment: unknown[]) => ({
  ecosystem: 'npm',
  identifier: '@example/server',
  version: '1.2.0',
  transport: 'stdio',
  runtimeArguments: [],
  packageArguments: [],
  environment,
});

describe('registry server → Add details', () => {
  it('asks a local package for its key, waits for a Saved Secret, and sends only what was given', () => {
    const registry = server({
      packages: [npmPackage([input('BRAVE_API_KEY', { required: true, secret: true }), input('BRAVE_REGION', { default: 'us' })])],
    });
    const model = buildMcpAddDetailModel(registry);
    if (!model.supported) throw new Error('expected a supported server');
    expect(model).toMatchObject({ transport: 'local', runs: 'npx', signIn: false });
    expect(model.fields.map((field) => [field.key, field.presentation, field.required, field.secret])).toEqual([
      ['BRAVE_API_KEY', 'env', true, true],
      ['BRAVE_REGION', 'env', false, false],
    ]);

    const seeded = seedMcpAddValues(model.fields);
    expect(missingMcpAddFields(model.fields, seeded).map((field) => field.key)).toEqual(['BRAVE_API_KEY']);
    const given = { ...seeded, BRAVE_API_KEY: { t: 'savedSecret' as const, secretId: 'secret-1' } };
    expect(missingMcpAddFields(model.fields, given)).toEqual([]);
    expect(mcpAddCreateInputs(given)).toEqual({
      BRAVE_API_KEY: { t: 'savedSecret', secretId: 'secret-1' },
      BRAVE_REGION: { t: 'literal', v: 'us' },
    });
    // The same values satisfy the real registry mapper, so Add cannot be offered for a server it would refuse.
    const mapped = mapMcpRegistryServerV1({ server: registry, id: 'id-1', name: 'brave', nowMs: 1, inputs: mcpAddCreateInputs(given) });
    expect(mapped.ok).toBe(true);
    const refused = mapMcpRegistryServerV1({ server: registry, id: 'id-1', name: 'brave', nowMs: 1, inputs: mcpAddCreateInputs(seeded) });
    expect(refused).toMatchObject({ ok: false, missingValues: [{ key: 'BRAVE_API_KEY' }] });
  });

  it('signs in once to a remote that declares no key, and asks the key of one that does', () => {
    const open = buildMcpAddDetailModel(server({ remotes: [{ transport: 'streamable-http', url: 'https://mcp.notion.com/mcp', inputs: [] }] }));
    expect(open).toMatchObject({ supported: true, transport: 'remote', runs: 'remoteSignIn', signIn: true, remoteHost: 'mcp.notion.com', fields: [] });

    const keyed = buildMcpAddDetailModel(server({
      remotes: [{ transport: 'streamable-http', url: 'https://api.example.com/mcp', inputs: [input('X-Api-Key', { target: 'header', required: true, secret: true })] }],
    }));
    if (!keyed.supported) throw new Error('expected a supported server');
    expect(keyed).toMatchObject({ runs: 'remote', signIn: false });
    expect(keyed.fields).toMatchObject([{ key: 'X-Api-Key', presentation: 'header', required: true }]);
  });

  it('prefers the sign-in remote over a package, and a package when the remote needs a key', () => {
    const remoteOpen = { transport: 'streamable-http', url: 'https://mcp.example.com/mcp', inputs: [] };
    expect(buildMcpAddDetailModel(server({ remotes: [remoteOpen], packages: [npmPackage([])] }))).toMatchObject({ transport: 'remote', signIn: true });
    const remoteKeyed = { ...remoteOpen, inputs: [input('X-Key', { target: 'header', required: true })] };
    expect(buildMcpAddDetailModel(server({ remotes: [remoteKeyed], packages: [npmPackage([])] }))).toMatchObject({ transport: 'local', runs: 'npx' });
  });

  it.each(['sse first', 'http first', 'remote only', 'nested bearer on preferred http'] as const)('saves the reviewed transport (%s)', async (variant) => {
    const open = { type: 'sse', url: 'https://sse.example.test/mcp' };
    const keyed = { type: 'streamable-http', url: 'https://http.example.test/mcp',
      headers: [{ name: 'X-Key', isRequired: true, isSecret: true }] };
    const nestedBearer = variant === 'nested bearer on preferred http';
    const local = variant === 'sse first' || variant === 'http first';
    const remotes = {
      'sse first': [open, keyed],
      'http first': [keyed, open],
      'remote only': [keyed],
      'nested bearer on preferred http': [{ ...open, headers: keyed.headers }, {
        ...keyed, headers: [{ name: 'Authorization', value: 'Bearer {token}',
          variables: { token: { isRequired: true, isSecret: true } } }],
      }],
    }[variant];
    const registryItem = { server: {
      name: 'io.github.example/server', version: '1.2.0', description: 'An example server.',
      remotes,
      packages: local ? [{ registryType: 'npm', identifier: '@example/server', version: '1.2.0',
        transport: { type: 'stdio' } }] : [],
    } };
    const host = createRegistryHostV1({ host: 'web', readSources: async () => BUILT_IN_REGISTRY_SOURCES_V1,
      http: { getJson: async () => ({ ok: true, value: registryItem, fetchedAt: 10 }),
        getText: async () => { throw new Error('Unexpected text read'); },
        getBytes: async () => { throw new Error('Unexpected bytes read'); } } });
    const pointer = { sourceId: 'builtin:mcp-registry', itemId: 'io.github.example/server', version: '1.2.0' };
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.items.read'].parse(
      await host.execute('registries.items.read', { kind: 'mcpServer', ...pointer }),
    );
    if (item.payload.kind !== 'mcpServer') throw new Error('expected an MCP registry item');
    const model = buildMcpAddDetailModel(item.payload.server);
    if (!model.supported) throw new Error('expected a supported server');
    const chosenSecret = { t: 'savedSecret' as const, secretId: 'chosen-ref' };
    const values = local ? seedMcpAddValues(model.fields) : { [nestedBearer ? 'token' : 'X-Key']: chosenSecret };

    let catalog: McpServerCatalogV1 = { v: 1, servers: [], bindings: [] };
    let revision = 0;
    const execute = createMcpServerActionExecuteV1({
      registryActionExecute: (request: { actionId: Parameters<typeof host.execute>[0]; input: unknown }) => host.execute(request.actionId, request.input),
      readCatalog: () => loadMcpServerCatalogV1({ mode: 'plain', material: null,
        readRow: async () => ({ status: 'present', revision, content: { t: 'plain', v: JSON.parse(JSON.stringify(catalog)) } }) }),
      mutate: (change, expectedRevision) => commitMcpServerCatalogMutationV1({ catalog, revision, change, scope: null,
        writeCatalog: async candidate => {
          if (candidate.expectedRevision !== expectedRevision) return { status: 'conflict', revision };
          catalog = candidate.catalog;
          return { status: 'updated', revision: ++revision, cursor: revision };
        } }),
      machine: async () => { throw new Error('Create and read do not start a server'); },
    });
    const created = await execute({ actionId: 'mcp.servers.create', context, input: {
      expectedRevision: 0, from: { registry: pointer }, inputs: mcpAddCreateInputs(values),
      ...(model.signIn ? { remote: { auth: { kind: 'oauth' } } } : {}),
    } });
    const receipt = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.create'].parse(created.ok ? created.result : null);
    if (!('serverId' in receipt)) throw new Error('expected one server');
    const read = await execute({ actionId: 'mcp.servers.read', context, input: { serverId: receipt.serverId } });
    expect(read).toMatchObject({ ok: true, result: { status: 'present', server: {
      transport: model.transport === 'local' ? 'stdio' : 'http',
    } } });
    expect(model).toMatchObject({ transport: local ? 'local' : 'remote', signIn: false });
    expect(read).toMatchObject({ result: { server: local
      ? { stdio: { command: 'npx' } }
      : { remote: { url: keyed.url, headers: nestedBearer
          ? { Authorization: { t: 'template', template: 'Bearer {token}', vars: { token: chosenSecret } } }
          : { 'X-Key': chosenSecret } } },
    } });
    if (nestedBearer) expect(catalog.servers[0]?.remote?.auth).toBeUndefined();
  });

  it('declines a server whose only package the mapper cannot run', () => {
    const nuget = { ...npmPackage([]), ecosystem: 'nuget' };
    expect(buildMcpAddDetailModel(server({ packages: [nuget] }))).toEqual({ supported: false });
  });

  it('knows a registry item that is already added, so the details offer Open', () => {
    const added = {
      id: 'server-1',
      name: 'brave',
      transport: 'stdio',
      env: {},
      createdAt: 1,
      updatedAt: 1,
      origin: {
        kind: 'registry',
        provenance: {
          sourceId: 'builtin:mcp-registry',
          format: 'mcp-registry',
          sourceUrl: 'https://registry.modelcontextprotocol.io',
          itemId: 'io.github.example/server',
          ref: { kind: 'version', version: '1.2.0' },
          importedAt: 1,
        },
      },
    } as unknown as McpServerCatalogEntryV1;
    expect(findAddedMcpServer([added], { sourceId: 'builtin:mcp-registry', itemId: 'io.github.example/server' })?.id).toBe('server-1');
    expect(findAddedMcpServer([added], { sourceId: 'other', itemId: 'io.github.example/server' })).toBeNull();
  });
});

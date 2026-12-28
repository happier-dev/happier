import { expect, it } from 'vitest';
import { isPersonManagedDataOperation, managedDataConnections, managedDataFields, managedDataLinkContent, managedDataResultRows, managedDataTargets } from './managedData';
import { readPlatformResourceName } from './platformTargetLink';
import { definePlugin, deploymentTargetRoleWithNativeSelectorV1, DeploymentTargetRoleInputProtocolSchemasV1, DeploymentTargetRoleResultV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import type { DeploymentTargetCredentialPrincipalV1 } from '@happier-dev/protocol/plugins/contributions/deploymentTargetRolesV1';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { seedInputByFieldHints } from '@happier-dev/protocol/inputs';
import { plugin as neonPlugin } from '../../../../../../packages/plugins/deployment-neon/src/manifest';
import { plugin as supabasePlugin } from '../../../../../../packages/plugins/deployment-supabase/src/manifest';
import { plugin as railwayPlugin } from '../../../../../../packages/plugins/deployment-railway/src/manifest';

const principal: DeploymentTargetCredentialPrincipalV1 = { kind: 'account', accountId: 'owner',
  purpose: { consumer: { pluginId: 'com.example.data', localId: 'link' }, purpose: 'manage' },
  target: { kind: 'account', account: { service: { pluginId: 'com.example.data', localId: 'account' }, accountId: 'token' } } };
const identity = { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'main' };

it('projects a data descriptor, its credential purpose and authored fields without a host provider catalog', () => {
  const service = { pluginId: 'com.example.credentials', localId: 'database' };
  const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
  const nativeSelectorSchema = { ...closed, properties: { branchId: { type: 'string', minLength: 1 } } } as const;
  const plugin = definePlugin({ id: 'com.example.data', version: '1.0.0', displayName: 'Database',
    hostAccess: { required: [{ id: 'manage', capability: 'connectedAccounts', reason: 'Manage the selected database',
      scope: { serviceRefs: [service], operations: ['use'], materializationKinds: ['httpHeaders'] } }], optional: [] },
    actions: { save: { title: 'Save connections', surfaces: ['ui'], execution: { target: 'account',
      account: { artifactId: 'account-runtime', exportName: 'activate' } }, dangerLevel: 'writesLocal', readOnly: false,
      confirmation: { title: 'Save these database connections?' },
      hostAccess: ['manage'], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'manage' }],
      inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1['connectionSecret.save'].jsonSchema, nativeSelectorSchema), resultSchema: closed,
      run: async () => ({}) }, delete: { title: 'Delete project', surfaces: ['ui'], execution: { target: 'account',
        account: { artifactId: 'account-runtime', exportName: 'activate' } }, dangerLevel: 'destructive', readOnly: false,
        confirmation: { title: 'Delete project?' }, inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1['projects.delete'].jsonSchema, nativeSelectorSchema),
        resultSchema: DeploymentTargetRoleResultV1ProtocolSchema, run: async () => ({ v: 1, state: 'succeeded', observedAtMs: 1, providerResourceAbsent: true } as const) },
      observe: { title: 'Observe project', surfaces: ['ui'], execution: { target: 'account',
        account: { artifactId: 'account-runtime', exportName: 'activate' } }, dangerLevel: 'safe', readOnly: true,
        inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1['projects.observe'].jsonSchema, nativeSelectorSchema),
        resultSchema: DeploymentTargetRoleResultV1ProtocolSchema, run: async () => ({ v: 1, state: 'succeeded', observedAtMs: 1, providerResourceAbsent: true } as const) } },
    deploymentTargets: { database: { role: 'data', title: 'Database', targetKind: 'database', icon: 'server-outline',
      targetSchema: closed, linkSchema: closed, nativeSelectorSchema, dataV1: { projects: { delete: 'delete', observe: 'observe' }, connectionSecret: { save: 'save' } } } } });
  const manifest = PluginPortableReleaseManifestV1Schema.parse(plugin.manifest);
  const [target] = managedDataTargets([{ manifest }]);
  expect(target?.targetId).toBe('database');
  expect(target?.teardown).toBe(true);
  // The provider's own words say what its delete takes with the project.
  expect(target?.teardownConsequence).toBe('Delete project?');
  const [withoutDeletion] = managedDataTargets([{ manifest: { ...manifest, contributes: { ...manifest.contributes,
    deploymentTargets: manifest.contributes.deploymentTargets?.map(descriptor => descriptor.role === 'data'
      ? { ...descriptor, dataV1: {} } : descriptor) } } }]);
  expect(withoutDeletion?.targetId).toBe('database');
  expect(withoutDeletion).not.toHaveProperty('teardown');
  expect(target?.operations[0]).toMatchObject({ role: 'connectionSecret.save',
    actionId: 'com.example.data/actions/save', credential: { purpose: 'manage', service } });
  expect(target?.operations[0]?.inputHints.fields.some(field => field.path === 'expectedRevision')).toBe(false);
  expect(target?.operations.map(operation => operation.role)).toEqual(['connectionSecret.save']);
});

it('keeps an ambiguous resource unlinked while exact provision/link identities remain recoverable', () => {
  // Creation provenance is authored by the host, never by client-supplied provider results.
  expect(managedDataLinkContent(principal, { state: 'provisioned', providerResourceOrigin: 'created', providerIdentity: identity,
    providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } })).toEqual({ credentialPrincipal: principal,
    providerIdentity: identity, providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } });
  expect(managedDataLinkContent(principal, { state: 'provisioned', providerIdentity: identity,
    providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } })).toEqual({ credentialPrincipal: principal,
    providerIdentity: identity, providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } });
  expect(managedDataLinkContent(principal, { status: 'outcome_unknown', providerIdentity: identity,
    providerEnvironment: { kind: 'native', selection: { branchId: 'main' } } })).toBeNull();
});

it('retains only produced opaque connection refs across partial saves and a provision result', () => {
  const partial = { status: 'partial', connections: { DATABASE_URL: { ref: 'secret:pooled', resourceRevision: 3 } }, incomplete: ['DIRECT_URL'] };
  expect(managedDataConnections(partial)).toEqual([{ name: 'DATABASE_URL', ref: 'secret:pooled', resourceRevision: 3 }]);
  expect(managedDataConnections({ connectionSave: { ...partial, connections: { ...partial.connections,
    DIRECT_URL: { ref: 'secret:migrations', resourceRevision: 4 } } } })).toHaveLength(2);
});

// P45 §3.2: native engine and provider-console facts survive association.
it('captures produced database presentation on the existing protected link without inventing missing facts', () => {
  const produced = { state: 'provisioned', providerIdentity: identity, providerEnvironment: { kind: 'native', selection: { branchId: 'main' } },
    engine: 'postgres', engineVersion: 17, providerConsole: { url: 'https://console.example.test/project', label: 'Open console' } };
  expect(managedDataLinkContent(principal, produced)).toMatchObject({ data: { engine: 'postgres', version: '17', providerConsole: produced.providerConsole } });
  expect(managedDataLinkContent(principal, { ...produced, engineVersion: undefined, providerConsole: undefined })).toMatchObject({ data: { engine: 'postgres' } });
  expect(managedDataLinkContent(principal, { ...produced, engine: undefined })).not.toHaveProperty('data');
});

// RAILWAY-VISUAL-ACCEPT2 N2: a provider whose resource id is opaque (a Railway service UUID) names the link by the
// name its link result returns, through the field the resource-name reader already prefers.
it('keeps the linked service name so an opaque provider id never becomes the database name', () => {
  const uuid = '3f2a9c1e-7b4d-4e8a-9f10-2c6d5b8e1a47';
  const linked = { serviceName: 'orders-db', engine: 'postgres',
    providerIdentity: { providerAccountId: 'shop-project', providerResourceId: uuid, providerEnvironment: 'staging-id' },
    providerEnvironment: { kind: 'native', selection: { projectId: 'shop-project', environmentId: 'staging-id', serviceId: uuid } } };
  const content = managedDataLinkContent(principal, linked);
  expect(content).toMatchObject({ preparedNative: { projectName: 'orders-db' } });
  expect(readPlatformResourceName(content ?? undefined)).toBe('orders-db');
  const unnamed = managedDataLinkContent(principal, { ...linked, serviceName: undefined });
  expect(unnamed).not.toHaveProperty('preparedNative');
  expect(readPlatformResourceName(unnamed ?? undefined)).toBeNull();
});

it('leaves what the removal review runs itself out of the choices for a managed database', () => {
  const roles = managedDataTargets([{ manifest: PluginPortableReleaseManifestV1Schema.parse(railwayPlugin.manifest) }])
    .flatMap(target => target.operations.map(operation => operation.role));
  expect(roles).toContain('projects.provision');
  expect(roles.filter(role => role.startsWith('projects.') && /delete|observe|teardown/iu.test(role))).toEqual([]);
});

it.each([
  { plugin: neonPlugin, answers: { providerAccountId: 'org', name: 'shop', regionId: 'aws-eu-central-1' } },
  { plugin: supabasePlugin, answers: { providerAccountId: 'org', name: 'shop', regionSelection: { type: 'specific', code: 'eu-central-1' },
    password: { ref: 'password', resourceRevision: 1 } } },
])('asks a person only what $plugin.manifest.id needs to create a database', ({ plugin, answers }) => {
  const operations = managedDataTargets([{ manifest: PluginPortableReleaseManifestV1Schema.parse(plugin.manifest) }])[0]!.operations;
  const create = operations.find(entry => entry.role === 'projects.provision')!;
  const seeded = seedInputByFieldHints(create, answers);
  const fields = managedDataFields(create, seeded);
  expect(fields.filter(field => field.required).map(field => field.path).sort()).toEqual(Object.keys(answers).sort());
  // Saving the connection for its creator needs no answer; the reviewed request still says who may use it.
  if (plugin === neonPlugin) {
    expect(fields).toHaveLength(3);
    expect(seeded).toMatchObject({ audience: {}, database: 'neondb', role: 'neondb_owner' });
  }
  // A Neon preview branch belongs to its pull request, which only the preview flow knows; a Supabase one needs just a name.
  const offered = operations.filter(isPersonManagedDataOperation);
  expect(offered.some(entry => entry.role === 'branches.create')).toBe(plugin === supabasePlugin);
  expect(offered.map(entry => entry.role)).toEqual(expect.arrayContaining(['projects.provision', 'projects.link', 'connectionSecret.save']));
  for (const operation of offered) {
    const shown = managedDataFields(operation, seedInputByFieldHints(operation, answers));
    expect(shown.filter(field => field.widget === 'json' || field.path === 'cursor').map(field => field.path), operation.role).toEqual([]);
  }
});

it.each([{}, { nextCursor: 'more' }])('shows a discovered Railway database on a result page %j', pagination => {
  expect(managedDataResultRows({ databases: [{ id: 'database-one', name: 'Orders' }], ...pagination }, 'Railway'))
    .toMatchObject([{ title: 'Orders' }]);
});

it('reads a provider answer as rows instead of its raw data', () => {
  expect(managedDataResultRows({ projects: [{ providerProjectId: 'fragrant-frost', name: 'shop', regionId: 'aws-eu-central-1' }], unavailableProjectIds: [] }, 'Neon'))
    .toEqual([{ title: 'shop', detail: 'aws-eu-central-1' }]);
  expect(managedDataResultRows({ providerAccountId: 'org', plan: 'free', regions: [], price: 'unknown' }, 'Neon'))
    .toEqual([{ title: 'Neon', detail: 'free' }]);
  expect(managedDataResultRows({ status: 'provisioned', engine: 'postgres', engineVersion: 17, providerIdentity: identity }, 'Neon'))
    .toEqual([{ title: 'project', detail: 'postgres 17' }]);
});

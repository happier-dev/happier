import { describe, expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { groupDeploymentConnections, projectDeploymentConnections } from './deploymentConnections';
describe('declared Environment connections', () => {
 it('retains managed database attachments and exact configure keys when domains are unavailable', () => {
  const detail = createDeploymentEnvironmentDetailV1();
  const targetLink = createDeploymentTargetLinkHeaderV1({ id: 'managed-db', role: 'data', targetKind: 'managed-postgres', machines: [], members: [],
    source: { kind: 'plugin', contribution: { pluginId: 'com.example.database', localId: 'database' } } });
  const result = projectDeploymentConnections({ ...detail, targetLinks: [{ targetLink }] },
    { status: 'unavailable', items: [], reason: 'machine_offline' });
  expect(result.status).toBe('partial');
  expect(result.items).toHaveLength(1);
  expect(result.items[0]).toMatchObject({ kind: 'database', id: 'managed-db', service: null, resource: 'managed-postgres',
    source: { kind: 'environment', id: detail.environment.id }, configure: { params: { deploymentService: 'managed-db' } } });
  expect(projectDeploymentConnections({ ...detail, targetLinks: [{ targetLink: { ...targetLink, state: 'detached', detachedAtMs: 1 } }] },
    { status: 'empty', items: [] }).items).toEqual([]);
 });
 it('projects database, volume and native domain routes without exposing credential bindings', () => {
  const detail = createDeploymentEnvironmentDetailV1();
  const templateDefinition = detail.content.definition.kind === 'folder' ? { kind: 'repository' as const, ref: 'main' } : detail.content.definition;
  const template: NonNullable<typeof detail.content.template> = { templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: 'sha256:' + 'a'.repeat(64) } }, definition: templateDefinition,
    services: ['app', 'db'], data: [{ engine: 'postgres' as const, service: 'db', variables: {} }],
    volumes: [{ id: 'storage', service: 'app', target: '/data', persistent: true, backup: true }] };
  const result = projectDeploymentConnections({ ...detail, environment: { ...detail.environment, runtimeTargetLinkId: 'current-runtime' }, content: { ...detail.content, template } },
    { status: 'ready', items: [
      { domain: { id: 'domain-old', targetLinkId: 'old-runtime' }, title: 'old.example.test', content: { hostname: 'old.example.test', target: { service: 'app', containerPort: 3000 } } },
      { domain: { id: 'domain-a', targetLinkId: 'current-runtime' }, title: 'example.test', content: { hostname: 'example.test', target: { service: 'app', containerPort: 3000 } } },
    ] });
  expect(result.status).toBe('ready');
  expect(projectDeploymentConnections({ ...detail, content: { ...detail.content, template: { ...template, data: [], volumes: [] } } }, { status: 'empty', items: [] }).status).toBe('empty');
  expect(projectDeploymentConnections({ ...detail, content: { ...detail.content, template } }, { status: 'ready', items: [], hasNextPage: true }).status).toBe('partial');
  expect(result.items.map(item => [item.kind, item.service])).toEqual([['database', 'db'], ['volume', 'app'], ['domain', 'app']]);
  expect(result.items[0]?.configure.params.deploymentService).toBe('db');
  expect(result.items[1]?.configure.params.deploymentTab).toBe('settings');
  expect(result.items[2]?.configure.params.deploymentTab).toBe('domains');
  expect(JSON.stringify(result)).not.toContain('bindings');
 });
 it('keeps known edges when domains fail and distinguishes undeclared metadata from an empty graph', () => {
  const detail = createDeploymentEnvironmentDetailV1();
  const linked = projectDeploymentConnections({ ...detail, content: { ...detail.content, bindings: [createDeploymentSecretVariableBindingV1({ name: 'PASSWORD', phase: 'runtime', resourceId: 'secret-custody-id', resourceRevision: 1 }), { purpose: 'variable', name: 'DATABASE_URL', phase: 'runtime', source: { kind: 'reference', environmentId: 'database-env', export: 'url', via: 'auto' } }] } }, { status: 'ready', items: [] });
  expect(JSON.stringify(linked)).not.toContain('secret-custody-id');
  expect(linked.items).toHaveLength(1);
  expect(linked.items[0]).toMatchObject({ kind: 'reference', targetEnvironmentId: 'database-env', export: 'url', configure: { params: { deploymentTab: 'variables' } } });
  expect(projectDeploymentConnections(detail, { status: 'loading', items: [] }).status).toBe('loading');
  expect(projectDeploymentConnections(detail, { status: 'unavailable', items: [], reason: 'machine_offline' })).toMatchObject({ status: 'partial', domains: { status: 'unavailable', reason: 'machine_offline' }, declarations: 'unknown' });
  expect(projectDeploymentConnections(detail, { status: 'ready', items: [] }).status).toBe('partial');
 });
 it('groups links by the service they name, counts a repeated one once and keeps the rest with the Environment', () => {
  const edge = (kind: 'database' | 'volume' | 'domain' | 'reference', id: string, service: string | null, resource: string, targetEnvironmentId?: string) =>
    ({ kind, id, service, resource, source: { kind: 'environment' as const, id: 'env' }, configure: {} as never, ...(targetEnvironmentId ? { targetEnvironmentId } : {}) });
  const grouped = groupDeploymentConnections([
    edge('domain', 'a', 'web', 'shop.example.test'), edge('domain', 'a', 'web', 'shop.example.test'),
    edge('domain', 'a-api', 'web', 'shop.example.test'), edge('domain', 'gone', 'removed', 'old.example.test'),
    edge('database', 'db', 'db', 'postgres'), edge('volume', 'rows', 'db', '/data'), edge('database', 'link', null, 'neon'),
    edge('reference', 'runtime:URL', null, 'url', 'billing'), edge('reference', 'runtime:KEY', null, 'key', 'billing'),
  ], ['web', 'worker', 'db']);
  expect(grouped.services.map(row => [row.service, row.addresses.length, row.volumes.length, row.database?.id ?? null]))
    .toEqual([['web', 2, 0, null], ['worker', 0, 0, null], ['db', 0, 1, 'db']]);
  expect(grouped.services[0]?.addresses.map(item => item.id)).toEqual(['a', 'a-api']);
  expect(grouped.addresses.map(item => item.resource)).toEqual(['old.example.test']);
  expect(grouped.uses.map(item => item.kind)).toEqual(['database', 'reference']);
 });
});

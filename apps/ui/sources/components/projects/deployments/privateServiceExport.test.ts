import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  buildPrivateServiceExportAuthoring,
  buildPrivateServiceExportPatch,
  buildStopPrivateServiceExportPatch,
  privateServiceExportAuthoring,
} from './privateServiceExport';

function privatePublicationDetail(): DeploymentEnvironmentReadDetailV1 & Readonly<{ content: NonNullable<DeploymentEnvironmentReadDetailV1['content']> }> {
  const base = createDeploymentEnvironmentDetailV1();
  return { ...base, content: { ...base.content,
    definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
      document: 'services:\n  postgres:\n    image: postgres:17\n', profiles: [], services: [] } },
    runtimeTargetLink: { ...base.targetLinks[0]!.targetLink,
      source: { kind: 'host', id: 'own-server' }, machines: ['machine-a'] },
    builtInUrls: null, memberVersions: {}, secretRevisions: [] };
}

describe('private service export authoring availability', () => {
  it('keeps a native stored service editable before a private network is observed', () => {
    expect(privateServiceExportAuthoring(privatePublicationDetail(), true))
      .toEqual({ kind: 'ready', source: 'stored', machineIds: ['machine-a'] });
  });

  it('consumes the existing edit decision, admits single-host repository sources, and refuses non-private exports', () => {
    const detail = privatePublicationDetail();
    expect(privateServiceExportAuthoring(detail, false)).toEqual({ kind: 'unavailable', reason: 'readOnly' });
    expect(privateServiceExportAuthoring({ ...detail,
      content: { ...detail.content, definition: { kind: 'repository', ref: 'main', compose: { path: 'deploy/compose.yaml', profiles: [], services: [] } } } }, true))
      .toEqual({ kind: 'ready', source: 'repository', machineIds: ['machine-a'], ref: 'main', composePath: 'deploy/compose.yaml' });
    expect(privateServiceExportAuthoring({ ...detail,
      content: { ...detail.content, definition: { kind: 'repository', ref: 'main', railpack: {} } } }, true))
      .toEqual({ kind: 'unavailable', reason: 'railpack' });
    expect(privateServiceExportAuthoring({ ...detail, content: { ...detail.content,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: [{ key: 'postgres', service: 'postgres',
        containerPort: 5432, scheme: 'postgres', exposure: 'public' }] } } }, true))
      .toEqual({ kind: 'unavailable', reason: 'unsupported' });
  });

  it('requires native host Machines; a platform Environment has no private sharing at all (PAGE-ACCEPT-176 D14)', () => {
    const detail = privatePublicationDetail();
    const runtime = detail.runtimeTargetLink!;
    const platform = { ...detail, runtimeTargetLink: { ...runtime,
      source: { kind: 'plugin' as const, contribution: { pluginId: 'example.platform', localId: 'runtime' } }, machines: [] } };
    expect(privateServiceExportAuthoring(platform, true)).toEqual({ kind: 'unavailable', reason: 'platformTarget' });
    expect(privateServiceExportAuthoring(platform, false)).toEqual({ kind: 'unavailable', reason: 'platformTarget' });
    expect(privateServiceExportAuthoring({ ...detail, runtimeTargetLink: { ...runtime, machines: [] } }, true))
      .toEqual({ kind: 'unavailable', reason: 'machineMissing' });
  });

  it('keeps an Environment with Happier network exports editable', () => {
    const detail = privatePublicationDetail();
    expect(privateServiceExportAuthoring({ ...detail, content: { ...detail.content,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, serviceExports: [{ key: 'postgres', service: 'postgres',
        containerPort: 5432, scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }] } } }, true))
      .toEqual({ kind: 'ready', source: 'stored', machineIds: ['machine-a'] });
  });

  it('refuses to bind one Machine address into Compose shared by several runtime Machines', () => {
    const detail = privatePublicationDetail();
    expect(privateServiceExportAuthoring({ ...detail, runtimeTargetLink: { ...detail.runtimeTargetLink!,
      machines: ['machine-a', 'machine-b'] } }, true))
      .toEqual({ kind: 'unavailable', reason: 'multipleMachines' });
  });
});

describe('private service export authoring', () => {
  it.each(['stored', 'repository'] as const)('preserves a saved publication when another name has incompatible reach (%s)', kind => {
    const base = privatePublicationDetail().content;
    const initial = kind === 'stored' ? base : { ...base, definition: { kind, ref: 'main' } };
    const first = { key: 'database', service: 'postgres', containerPort: 5432,
      scheme: 'postgres', reach: { kind: 'happierNetwork' as const } };
    const afterward = { ...initial, ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true,
      serviceExports: buildPrivateServiceExportAuthoring(initial, first).patch.ownServer?.serviceExports } };
    const second = { ...first, key: 'reporting', hostPort: 5432,
      reach: { kind: 'privateNetwork' as const, privateNetwork: 'office', hostAddress: '100.81.1.12' } };
    expect(() => buildPrivateServiceExportAuthoring(afterward, second)).toThrow(expect.objectContaining({ code: 'invalid_parameters' }));
    expect(buildPrivateServiceExportAuthoring(afterward, { ...first, key: 'reporting' }).patch.ownServer?.serviceExports
      ?.map(entry => entry.key)).toEqual(['database', 'reporting']);
    expect(buildPrivateServiceExportAuthoring(afterward, { ...second, key: first.key }).patch.ownServer?.serviceExports
      ?.map(entry => entry.exposure)).toEqual(['privateNetwork']);
  });

  it('stops only the saved private publication and preserves other ports in the Environment update', () => {
    const base = privatePublicationDetail().content;
    if (base.definition.kind !== 'stored') throw new Error('Expected stored Compose');
    const other = { key: 'metrics', service: 'postgres', containerPort: 9090, scheme: 'http',
      exposure: 'privateNetwork' as const, privateNetwork: 'operations' };
    const withShare = buildPrivateServiceExportPatch(base, { key: 'database', service: 'postgres', containerPort: 5432,
      scheme: 'postgres', reach: { kind: 'happierNetwork' } });
    const content = { ...base,
      definition: { ...base.definition, document: `services:\n  postgres:\n    image: postgres:17\n    ports:\n      - {target: 5432, host_ip: 127.0.0.1, protocol: tcp}\n      - "5432:5432/udp"\n      - {target: 9090, host_ip: 100.81.1.12, published: "9090"}\n` },
      ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true, serviceExports: [...withShare.ownServer.serviceExports, other] } };
    const patch = buildStopPrivateServiceExportPatch(content, 'database');
    expect(patch.ownServer.serviceExports).toEqual([other]);
    expect(parse(patch.definition.document).services.postgres.ports).toEqual([
      '5432:5432/udp', { target: 9090, host_ip: '100.81.1.12', published: '9090' },
    ]);
  });

  it('saves the selected concrete publication and export together, preserving other ports and source inputs', () => {
    const base = createDeploymentEnvironmentDetailV1().content;
    const content = { ...base, definition: { kind: 'stored' as const, contentRevision: 4,
      composeDigest: `sha256:${'a'.repeat(64)}`,
      document: 'services:\n  db:\n    image: postgres:17\n    ports:\n      - "5432:5432"\n      - "127.0.0.1:9100:9100"\n  app:\n    image: app:1\n',
      profiles: ['data'], services: ['db', 'app'], publicFiles: [{ path: 'settings.conf', content: 'retained' }] } };
    const patch = buildPrivateServiceExportPatch(content, { key: 'database', service: 'db', containerPort: 5432,
      scheme: 'postgres', hostPort: 15432, reach: { kind: 'privateNetwork', privateNetwork: 'shop-net', hostAddress: '100.81.1.12' } });
    expect(patch.ownServer.serviceExports).toEqual([{ key: 'database', service: 'db', containerPort: 5432,
      scheme: 'postgres', exposure: 'privateNetwork', privateNetwork: 'shop-net' }]);
    expect(patch.definition).toMatchObject({ from: 'compose', profiles: ['data'], services: ['db', 'app'],
      publicFiles: [{ path: 'settings.conf', content: 'retained' }] });
    expect(parse(patch.definition.document)).toEqual({ services: {
      db: { image: 'postgres:17', ports: ['127.0.0.1:9100:9100',
        { target: 5432, published: '15432', host_ip: '100.81.1.12', protocol: 'tcp' }] }, app: { image: 'app:1' },
    } });
  });

  it('replaces an IPv6 or long-form TCP publication but preserves UDP and unrelated exports', () => {
    const base = createDeploymentEnvironmentDetailV1().content;
    const content = { ...base, ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true,
      serviceExports: [{ key: 'other', service: 'app', containerPort: 8080, scheme: 'http',
        exposure: 'privateNetwork' as const, privateNetwork: 'shop-net' }] },
      definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
        document: 'services:\n  db:\n    image: postgres:17\n    ports:\n      - "[::]:5432:5432"\n      - { target: 5432, published: "5433", host_ip: "0.0.0.0" }\n      - "5432:5432/udp"\n',
        profiles: [], services: [] } };
    const patch = buildPrivateServiceExportPatch(content, { key: 'database', service: 'db', containerPort: 5432,
      scheme: 'postgres', hostPort: 15432, reach: { kind: 'privateNetwork', privateNetwork: 'shop-net', hostAddress: 'fd00::1' } });
    expect(parse(patch.definition.document).services.db.ports).toEqual(['5432:5432/udp',
      { target: 5432, published: '15432', host_ip: 'fd00::1', protocol: 'tcp' }]);
    expect(patch.ownServer.serviceExports.map(entry => entry.key)).toEqual(['other', 'database']);
  });

  it('shares through the Happier network on this Machine only, keeping native-network exports beside it', () => {
    const base = createDeploymentEnvironmentDetailV1().content;
    const native = { key: 'cache', service: 'cache', containerPort: 6379, scheme: 'redis',
      exposure: 'privateNetwork' as const, privateNetwork: 'shop-net' };
    const content = { ...base, ownServer: { rollout: 'recreate' as const, autoRestorePreviousRelease: true, serviceExports: [native] },
      definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}`,
        document: 'services:\n  db:\n    image: postgres:17\n    ports:\n      - "5432:5432"\n  cache:\n    image: redis:7\n',
        profiles: [], services: [] } };
    const patch = buildPrivateServiceExportPatch(content, { key: 'database', service: 'db', containerPort: 5432,
      scheme: 'postgres', hostPort: 15432, reach: { kind: 'happierNetwork' } });
    expect(patch.ownServer.serviceExports).toEqual([native, { key: 'database', service: 'db', containerPort: 5432,
      scheme: 'postgres', exposure: 'loopback', transport: { kind: 'iroh' } }]);
    expect(parse(patch.definition.document).services.db.ports).toEqual([
      { target: 5432, published: '15432', host_ip: '127.0.0.1', protocol: 'tcp' }]);
    // Sharing another service later keeps the Happier network export as it was.
    const next = buildPrivateServiceExportPatch({ ...content, ownServer: { ...content.ownServer, serviceExports: patch.ownServer.serviceExports },
      definition: { ...content.definition, document: patch.definition.document } }, { key: 'cache', service: 'cache', containerPort: 6379,
      scheme: 'redis', hostPort: 16379, reach: { kind: 'happierNetwork' } });
    expect(next.ownServer.serviceExports.map(entry => [entry.key, entry.exposure])).toEqual([['database', 'loopback'], ['cache', 'loopback']]);
  });

  it('keeps normalized Compose output readable when the stored source is JSON', () => {
    const base = createDeploymentEnvironmentDetailV1().content;
    const content = { ...base, definition: { kind: 'stored' as const, contentRevision: 1,
      composeDigest: `sha256:${'a'.repeat(64)}`,
      document: '{"services":{"db":{"image":"postgres:17","ports":["5432:5432"]}}}',
      profiles: [], services: ['db'] } };
    const patch = buildPrivateServiceExportPatch(content, { key: 'database', service: 'db', containerPort: 5432,
      scheme: 'postgres', hostPort: 15432, reach: { kind: 'happierNetwork' } });
    expect(patch.definition.document).toContain('services:');
    expect(patch.definition.document).not.toMatch(/^"services":/m);
    expect(patch.definition.document).not.toMatch(/^    "image":/m);
    expect(parse(patch.definition.document).services.db.image).toBe('postgres:17');
  });

  it('authors a serviceExports-only patch plus repositoryUpdate proposal for repository-defined Environments without creating a stored definition override', () => {
    const base = createDeploymentEnvironmentDetailV1().content;
    const authored = buildPrivateServiceExportAuthoring(base, {
      key: 'postgres',
      service: 'postgres',
      containerPort: 5432,
      scheme: 'postgres',
      hostPort: 15432,
      reach: { kind: 'privateNetwork', privateNetwork: 'shop-net', hostAddress: '100.81.1.12' },
    });
    expect(authored.patch).toEqual({
      ownServer: {
        serviceExports: [{
          key: 'postgres',
          service: 'postgres',
          containerPort: 5432,
          scheme: 'postgres',
          exposure: 'privateNetwork',
          privateNetwork: 'shop-net',
        }],
      },
    });
    expect('definition' in authored.patch).toBe(false);
    expect(authored.repositoryUpdate).toEqual({
      ref: 'main',
      composePath: 'compose.yaml',
      service: 'postgres',
      containerPort: 5432,
      hostAddress: '100.81.1.12',
      hostPort: 15432,
    });
  });
});
